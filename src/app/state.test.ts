/** The profile while a storage of the user's own changes it: what is saved, refused or erased. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { fromB64u, fromUtf8 } from "../lib/bytes";
import { type KeptRecord, keptOf } from "../model/kept";
import { foundGroup, type GroupRecord, GroupSession } from "../model/session";
import { MemoryStore } from "../model/store";

// The page this module expects, which bun has not.
const g = globalThis as unknown as Record<string, unknown>;
const events = { addEventListener() {}, removeEventListener() {} };
const page: Record<string, unknown> = {
  window: events,
  document: { ...events, title: "", visibilityState: "visible", hasFocus: () => true },
  location: { hash: "", pathname: "/", search: "", hostname: "localhost", replace() {} },
  history: { pushState() {}, replaceState() {} },
};
const before = Object.fromEntries(Object.keys(page).map((k) => [k, g[k]]));
Object.assign(globalThis, page);
const usual = { save: MemoryStore.prototype.saveProfile, wipe: MemoryStore.prototype.wipe };
afterAll(() => {
  Object.assign(globalThis, before);
  MemoryStore.prototype.saveProfile = usual.save;
  MemoryStore.prototype.wipe = usual.wipe;
});

const { settings } = await import("./settings");
// No network.
settings.value = { ...settings.value, relays: [], trackers: [], stun: [] };
const state = await import("./state");
const { applyKept } = await import("./apply-kept");
const { groups, phase } = state;

/** What the device holds. */
let disk: GroupRecord[] = [];
/** Called before each save; it may reject. */
let onSave: () => Promise<void> | void = () => {};
MemoryStore.prototype.saveProfile = async (blob: Uint8Array, may?: () => boolean) => {
  await onSave();
  if (may && !may()) throw new Error("called off"); // as in a transaction
  disk = (JSON.parse(fromUtf8(blob)) as { groups: GroupRecord[] }).groups;
};
let wipes = 0;
let onWipe: () => Promise<void> | void = () => {};
MemoryStore.prototype.wipe = async () => {
  await onWipe();
  wipes++;
  disk = [];
};

const refuse = () => {
  throw new Error("full");
};
const names = (list: { name: string }[]) => list.map((x) => x.name).sort();
const recordOf = (id: string) => groups.value.find((x) => x.id === id) as GroupRecord;
const make = (name: string) =>
  foundGroup({ name, about: "", vouches: 1, organizer: false, memberName: "Ada" }).record;
/** Holds the next saves until the function given is called. */
const holdSaves = () => {
  let go = () => {};
  const until = new Promise<void>((resolve) => {
    go = resolve;
  });
  onSave = () => until;
  return go;
};
const kept = (r: GroupRecord, extra: Partial<KeptRecord> = {}): KeptRecord => ({
  ...keptOf(r),
  ...extra,
});
/** As the sync does. */
const apply = async (next: [GroupRecord, KeptRecord | null][]) => {
  await state.settled();
  return applyKept(
    new Map(next.map(([r, k]) => [r.id, k])),
    new Map(next.map(([r]) => [r.id, keptOf(r)])),
  );
};

let one: GroupRecord;
let two: GroupRecord;
beforeEach(async () => {
  onSave = () => {};
  onWipe = () => {};
  await state.settled();
  phase.value = "ready";
  [one, two] = [make("One"), make("Two")];
  groups.value = [one, two];
  expect(await state.save()).toBe(true);
});

test("a group that could not be left comes back alone: what a sync brought stays", async () => {
  let go = () => {};
  onSave = () => new Promise((_, reject) => (go = () => reject(new Error("full"))));
  const leaving = state.leaveGroup(one.id);
  await Promise.resolve();
  await Bun.sleep(1);
  expect(names(groups.value)).toEqual(["Two"]);
  // The sync waits for it, then reads what is really there.
  const syncing = apply([[two, kept(two, { memberName: "Bea" })]]);
  await Bun.sleep(1);
  const refused = go;
  onSave = () => {};
  refused();
  await expect(leaving).rejects.toThrow("full");
  expect(await syncing).toBe(true);
  expect(names(groups.value)).toEqual(["One", "Two"]);
  expect(recordOf(two.id).memberName).toBe("Bea");
  expect(names(disk)).toEqual(["One", "Two"]);
});

test("a group left while a sync is refused stays left, and the others are as they were", async () => {
  let go = () => {};
  onSave = () => new Promise((_, reject) => (go = () => reject(new Error("full"))));
  const syncing = apply([
    [one, kept(one, { memberName: "Bea" })],
    [two, null],
  ]);
  await Bun.sleep(1);
  const refused = go;
  onSave = () => {};
  const leaving = state.leaveGroup(one.id);
  refused();
  await expect(syncing).rejects.toThrow("full");
  await leaving;
  expect(names(groups.value)).toEqual(["Two"]);
  expect(state.session(two.id)?.record.name).toBe("Two");
});

test("a session that was replaced changes nothing any more", async () => {
  await state.restartSessions();
  const old = state.session(one.id) as GroupSession;
  let go = () => {};
  onSave = () => new Promise((resolve) => (go = resolve));
  const syncing = apply([[one, kept(one, { memberName: "Bea" })]]);
  await Bun.sleep(1);
  // What it was still doing ends now: no other session has taken its place yet.
  expect(state.session(one.id)).toBeUndefined();
  old.dismissRequest("someone");
  const written = go;
  onSave = () => {};
  written();
  expect(await syncing).toBe(true);
  expect(recordOf(one.id)).toMatchObject({ memberName: "Bea" });
  expect(recordOf(one.id).dismissed).toBeUndefined();
  expect(state.session(one.id)?.record.memberName).toBe("Bea");
  expect(state.session(one.id)).not.toBe(old);
});

test("a refused sync leaves every session on the group as it is", async () => {
  await state.restartSessions();
  let go = () => {};
  onSave = () => new Promise((_, reject) => (go = () => reject(new Error("full"))));
  const syncing = apply([[one, kept(one, { memberName: "Bea" })]]);
  await Bun.sleep(1);
  // The phone wakes up meanwhile: sessions start with what is shown.
  await state.restartSessions();
  const refused = go;
  onSave = () => {};
  refused();
  await expect(syncing).rejects.toThrow("full");
  expect(recordOf(one.id).memberName).toBe("Ada");
  expect(state.session(one.id)?.record.memberName).toBe("Ada");
});

test("another tab that takes over: written is written, and nothing is written after", async () => {
  const save = MemoryStore.prototype.saveProfile;
  MemoryStore.prototype.saveProfile = async (blob: Uint8Array) => {
    await save(blob);
    phase.value = "elsewhere";
  };
  expect(await apply([[one, kept(one, { memberName: "Bea" })]])).toBe(true);
  MemoryStore.prototype.saveProfile = save;
  expect(disk.find((x) => x.id === one.id)?.memberName).toBe("Bea");
  await expect(apply([[two, null]])).rejects.toThrow("not open");
  expect(names(disk)).toEqual(["One", "Two"]);
  expect(await state.save()).toBe(false);
});

test("a slow storage: nothing is written once another tab took over, or the sync was called off", async () => {
  let go = holdSaves();
  const stop = new AbortController();
  await state.settled();
  const syncing = applyKept(
    new Map([[one.id, null]]),
    new Map([[one.id, keptOf(one)]]),
    stop.signal,
  );
  await Bun.sleep(1);
  stop.abort();
  go();
  await expect(syncing).rejects.toThrow();
  expect(names(groups.value)).toEqual(["One", "Two"]);
  expect(state.saveError.value).toBe(false); // nothing went wrong with the storage
  expect(state.session(one.id)).toBeInstanceOf(GroupSession);

  go = holdSaves();
  const late = state.save();
  await Bun.sleep(1);
  groups.value = [two];
  phase.value = "elsewhere";
  go();
  expect(await late).toBe(false);
  expect(names(disk)).toEqual(["One", "Two"]);
});

test("what is refused is taken back before the next save, which would write it", async () => {
  for (const work of [
    () => apply([[one, null]]),
    () => state.leaveGroup(one.id),
    () => state.setPassphrase("a passphrase"),
  ]) {
    let fail: (() => void) | undefined;
    onSave = () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error("full"));
      });
    const working = work();
    while (!fail) await Bun.sleep(1);
    onSave = () => {};
    const next = state.save();
    fail();
    await expect(working).rejects.toThrow("full");
    expect(await next).toBe(true);
    expect(names(groups.value)).toEqual(["One", "Two"]);
    expect(names(disk)).toEqual(["One", "Two"]);
  }
});

test("a group that comes back takes nothing of the member who left it", async () => {
  const { forget } = MemoryStore.prototype;
  let refuseIt = true;
  const forgotten: string[] = [];
  MemoryStore.prototype.forget = async (id) => {
    if (refuseIt) throw new Error("full");
    forgotten.push(id);
  };
  try {
    expect(await apply([[one, null]])).toBe(true); // left, though its events could not be removed
    const back = new Map([[one.id, kept(one)]]);
    // Its unsent vote is still there: no session may offer it to peers.
    await expect(applyKept(back, new Map())).rejects.toThrow("full");
    expect(names(groups.value)).toEqual(["Two"]);
    refuseIt = false;
    expect(await applyKept(back, new Map())).toBe(true);
    expect(forgotten).toEqual([one.id]);
  } finally {
    MemoryStore.prototype.forget = forget;
  }
});

test("a group joined twice at once, or while a sync brings it, is one member", async () => {
  const far = make("Far");
  const invite = { secret: fromB64u(far.secret), genesisId: far.genesisId };
  const seeds = () => groups.value.filter((x) => x.id === far.id).map((x) => x.seed);
  await Promise.all([state.joinGroup(invite, "Ada"), state.joinGroup(invite, "Ada")]);
  expect(seeds().length).toBe(1);
  await state.leaveGroup(far.id);

  // The events left of a former stay take a while to go.
  const { forget } = MemoryStore.prototype;
  let go = () => {};
  const slow = new Promise<void>((resolve) => {
    go = resolve;
  });
  let calls = 0;
  MemoryStore.prototype.forget = async () => {
    if (++calls === 1) await slow;
  };
  try {
    const joining = state.joinGroup(invite, "Ada");
    while (!calls) await Bun.sleep(1);
    expect(await applyKept(new Map([[far.id, kept(far)]]), new Map())).toBe(true);
    go();
    expect(await joining).toBe(far.id);
    expect(seeds()).toEqual([far.seed]);
  } finally {
    MemoryStore.prototype.forget = forget;
  }
});

test("what changed while a sync made room for a group is saved before it is refused", async () => {
  const back = make("Back");
  const { forget } = MemoryStore.prototype;
  const stop = new AbortController();
  MemoryStore.prototype.forget = async () => {
    // Two changes are on their way as the sync goes on, and is called off.
    groups.value = groups.value.map((x) => (x.id === two.id ? { ...x, memberName: "Eve" } : x));
    void state.save();
    void state.save();
    stop.abort();
  };
  try {
    const next = new Map([
      [back.id, kept(back)],
      [one.id, null],
    ]);
    const working = applyKept(next, new Map([[one.id, keptOf(one)]]), stop.signal);
    await expect(working).rejects.toThrow();
    await state.settled();
    expect(names(groups.value)).toEqual(["One", "Two"]);
    expect(names(disk)).toEqual(["One", "Two"]);
  } finally {
    MemoryStore.prototype.forget = forget;
  }
});

test("a group whose save is refused leaves nothing, whatever else was being saved", async () => {
  const far = make("Far");
  const invite = { secret: fromB64u(far.secret), genesisId: far.genesisId };
  const refused = async (work: () => Promise<unknown>) => {
    const go = holdSaves();
    void state.save(); // an earlier change, on a slow storage
    const working = work();
    await Bun.sleep(5);
    let reject = () => {};
    let asked = false;
    onSave = () => {
      asked = true;
      return new Promise((_, no) => {
        reject = () => no(new Error("full"));
      });
    };
    go();
    while (!asked) await Bun.sleep(1);
    await state.restartSessions(); // back online meanwhile
    onSave = () => {};
    reject();
    await expect(working).rejects.toThrow("full");
    expect(names(groups.value)).toEqual(["One", "Two"]);
    expect(names(disk)).toEqual(["One", "Two"]);
    expect([...state.sessions.keys()].sort()).toEqual([one.id, two.id].sort());
  };
  await refused(() => state.joinGroup(invite, "Ada"));
  await refused(() => state.leaveGroup(one.id));
});

test("a group is never on the device without its first event", async () => {
  const opts = { name: "New", about: "", vouches: 1, organizer: false, memberName: "" };
  const { saveProfile } = MemoryStore.prototype;
  let stored = 0;
  MemoryStore.prototype.saveProfile = async (blob: Uint8Array) => {
    const { groups: list } = JSON.parse(fromUtf8(blob)) as { groups: GroupRecord[] };
    const made = list.find((x) => x.name === "New");
    if (made) stored = Math.max(stored, (await state.store.wires(made.id)).length);
    return saveProfile(blob);
  };
  try {
    const id = await state.createGroup(opts);
    expect(stored).toBe(1);
    const s = state.session(id) as GroupSession;
    expect(s.view.value?.genesis?.name).toBe("New");
    expect(s.view.value?.me).toBeTruthy();
    expect(await state.store.wires(id)).toHaveLength(1);
  } finally {
    MemoryStore.prototype.saveProfile = saveProfile;
  }
});

test("a group made as another tab takes over starts nothing here", async () => {
  const { saveProfile } = MemoryStore.prototype;
  MemoryStore.prototype.saveProfile = async (blob: Uint8Array) => {
    await saveProfile(blob);
    phase.value = "elsewhere";
  };
  const before = state.sessions.size;
  const opts = { name: "New", about: "", vouches: 1, organizer: false, memberName: "" };
  await expect(state.createGroup(opts)).rejects.toThrow("not open");
  MemoryStore.prototype.saveProfile = saveProfile;
  expect(state.sessions.size).toBe(before);
  expect(names(disk)).toContain("New"); // for the other tab
});

test("what this tab may not save is no success: the group's events stay, and none is made", async () => {
  const forgotten: string[] = [];
  const { forget } = MemoryStore.prototype;
  MemoryStore.prototype.forget = async (id) => void forgotten.push(id);
  try {
    phase.value = "elsewhere";
    await expect(state.leaveGroup(one.id)).rejects.toThrow("not open");
    expect(forgotten).toEqual([]);
    expect(names(groups.value)).toEqual(["One", "Two"]);
    expect(state.session(one.id)).toBeUndefined();
    const opts = { name: "New", about: "", vouches: 1, organizer: false, memberName: "" };
    await expect(state.createGroup(opts)).rejects.toThrow("not open");
    await expect(state.setPassphrase("a passphrase")).rejects.toThrow("not open");
    expect(state.locked.value).toBe(false);
  } finally {
    MemoryStore.prototype.forget = forget;
  }
});

test("no session starts on what a sync has not saved yet", async () => {
  await state.restartSessions();
  const go = holdSaves();
  const syncing = apply([[one, kept(one, { memberName: "Bea" })]]);
  await Bun.sleep(1);
  await state.restartSessions();
  // What it would make (entry passwords) could be taken back with the rest.
  expect(state.session(one.id)).toBeUndefined();
  expect(state.session(two.id)).toBeInstanceOf(GroupSession);
  go();
  expect(await syncing).toBe(true);
  expect(state.session(one.id)?.record.memberName).toBe("Bea");
});

test("a group changed since the sync read it is left alone", async () => {
  groups.value = groups.value.map((x) => (x.id === one.id ? { ...x, memberName: "Eve" } : x));
  expect(await apply([[one, null]])).toBe(false);
  expect(names(groups.value)).toEqual(["One", "Two"]);
});

test("what the browser refuses to erase is all still there, and goes on", async () => {
  onWipe = refuse;
  const done = wipes;
  const erasing = state.wipeAll();
  expect(state.holding()).toBe(false);
  // A group made at that moment is saved once it is known that nothing is erased.
  const later = make("Three");
  groups.value = [...groups.value, later];
  expect(await state.save()).toBe(false);
  await expect(erasing).rejects.toThrow("full");
  expect(state.holding()).toBe(true);
  await state.settled();
  expect(wipes).toBe(done);
  expect(names(disk)).toEqual(["One", "Three", "Two"]);
  expect(state.session(one.id)).toBeInstanceOf(GroupSession);
});

test("a locked profile that cannot be erased is not replaced by an empty one", async () => {
  onWipe = refuse;
  phase.value = "locked";
  groups.value = [];
  await expect(state.wipeAll()).rejects.toThrow("full");
  await state.settled();
  expect(names(disk)).toEqual(["One", "Two"]);
});

// Last: nothing of this tab is saved after it.
test("nothing is written back once all is erased, nor read for a sync", async () => {
  await state.restartSessions();
  const old = state.session(one.id) as GroupSession;
  await state.wipeAll();
  expect(disk).toEqual([]);
  expect(state.holding()).toBe(false);
  old.dismissRequest("someone");
  expect(await state.save()).toBe(false);
  // The page is left once the storage was told, which can take a while: nothing starts again.
  expect(groups.value).toEqual([]);
  groups.value = [one];
  await state.restartSessions();
  expect(state.session(one.id)).toBeUndefined();
  expect(disk).toEqual([]);
});
