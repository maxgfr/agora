import { expect, test } from "bun:test";
import { randomBytes, toB64u } from "../lib/bytes";
import { type KeptRecord, keptOf, same } from "./kept";
import { mergeKept, readKept, withOwn } from "./kept-merge";
import { foundGroup, type GroupRecord } from "./session";

const record = (extra: Partial<GroupRecord> = {}): GroupRecord => ({
  ...foundGroup({ name: "Club", about: "", vouches: 1, organizer: true, memberName: "Ada" }).record,
  ...extra,
});
const key = (o: KeptRecord["organizer"]) => (o ?? []).map((x) => x.secret);

test("what is this device's own never leaves it", () => {
  const here = record({
    unsent: ["a vote"],
    unsentNamed: ["a vouch"],
    syncedAt: 12,
    ticket: { issuer: "i", factor: "blinding", request: "r" },
    pendingAdmit: { at: 1, event: "p" },
    admitAfter: 7,
    asked: ["Bob B."],
    dismissed: ["Eve's key"],
    dropped: ["another's vote"],
  });
  here.organizer = (here.organizer ?? []).map((o) => ({ ...o, served: 3 }));
  const kept = keptOf(here);
  expect(JSON.stringify(kept)).not.toMatch(
    /unsent|syncedAt|a vote|a vouch|ticket|blinding|admitAfter|asked|Bob B|dismissed|Eve's|served|dropped|another's|Club/,
  );
  // What comes back leaves them as they are here, and never brings another device's.
  const foreign = { ...kept, rules: "r", unsent: ["theirs"] } as unknown as KeptRecord;
  expect(withOwn(foreign, here)).toEqual({ ...here, rules: "r" });
  const { admitAfter, ...rest } = withOwn(foreign, undefined);
  expect(rest).toEqual({
    ...kept,
    name: "", // its events say it
    rules: "r",
    organizer: (kept.organizer ?? []).map((o) => ({ ...o, served: 0 })),
  });
  expect(admitAfter).toBeGreaterThan(Date.now() + 9 * 60_000);
  // With none on its way, one made here later has nothing to wait for but the group's history.
  expect(withOwn(keptOf(record()), undefined).admitAfter).toBe(1);
});

test("another member's record takes nothing of ours", () => {
  const here = record({ unsent: ["a vote"], ticket: { issuer: "i", factor: "f", request: "r" } });
  const other = { ...keptOf(here), seed: toB64u(randomBytes(32)) };
  const { admitAfter, ...rest } = withOwn(other, here);
  // Its name is the group's, and what was not sent yet stays unsent.
  expect(rest).toEqual({
    ...other,
    name: "Club",
    organizer: here.organizer as { secret: string; served: number }[],
    dropped: ["a vote"],
  });
  expect(admitAfter).toBe(1);
  // Whichever comes next.
  expect(withOwn(keptOf(here), { ...rest, unsent: ["b"] }).dropped).toEqual(["a vote", "b"]);
});

test("an admission made on another device is left to it for a while", () => {
  const here = record();
  const at = Date.now() + 60_000;
  const theirs = { ...keptOf(here), pendingAdmit: { at, event: "e" } };
  expect(withOwn(theirs, here).admitAfter).toBe(at + 10 * 60_000);
  expect(withOwn(theirs, undefined).admitAfter).toBe(at + 10 * 60_000);
  // Due long before the backup was put back: from now.
  const old = { ...theirs, pendingAdmit: { at: 1000, event: "e" } };
  expect(withOwn(old, here).admitAfter).toBeGreaterThan(Date.now() + 9 * 60_000);
  // Ours is not, and one that was published leaves nothing.
  expect(withOwn(theirs, { ...here, pendingAdmit: theirs.pendingAdmit }).admitAfter).toBe(
    undefined,
  );
  const done = { ...here, admitAfter: 5, syncedAt: 1 };
  // Published there: the next one has nothing to wait for, but the history if it is not in yet.
  expect(withOwn(keptOf(here), done).admitAfter).toBe(1);
  expect(withOwn(keptOf(here), here).admitAfter).toBeUndefined();
});

test("a record comes back as it was, whatever the order of its fields", () => {
  const kept = keptOf(record({ memberName: "Bob", heard: ["h"], rules: "" }));
  const shuffled = Object.fromEntries(Object.entries(kept).reverse());
  expect(same(kept, shuffled)).toBe(true);
  expect(same(kept, { ...kept, heard: ["h", "i"] })).toBe(false);
  expect(readKept(kept.id, shuffled)).toEqual(kept);
});

test("what would keep the app from opening is refused", () => {
  const kept = keptOf(record());
  const other = keptOf(record());
  for (const [why, bad] of Object.entries({
    "not an object": "x",
    "another group's id": { ...kept, id: other.id },
    "another group's secret": { ...kept, secret: other.secret },
    "a short seed": { ...kept, seed: toB64u(randomBytes(31)) },
    "a box key of the wrong size": { ...kept, boxKey: toB64u(randomBytes(12)) },
    "a box key of someone else": { ...kept, boxKey: other.boxKey },
    "a list that is none": { ...kept, heard: "Bob" },
    "an organizer key that is none": { ...kept, organizer: [{ secret: 1 }] },
    "passwords without a list": { ...kept, passwords: [{ batch: "b", at: 1 }] },
  }))
    expect(readKept(kept.id, bad), why).toBeNull();
  expect(readKept(other.id, kept)).toBeNull();
});

test("what two devices did since their last sync is all there", () => {
  const base = keptOf(
    record({ passwords: [{ batch: "old", codes: ["1"], at: 1 }], heard: ["r"], memberName: "Ada" }),
  );
  const batch = (name: string) => ({ batch: name, codes: ["2"], at: 2 });
  const mine = {
    ...base,
    heard: ["r", "m"],
    memberName: "Bea",
    passwords: [...(base.passwords ?? []), batch("mine")],
  };
  const theirs = {
    ...base,
    heard: ["r", "t"],
    organizer: [...(base.organizer ?? []), { secret: "imported" }],
    passwords: [batch("theirs")],
    pendingAdmit: { at: 5, event: "e" },
  };
  const merged = mergeKept(base, mine, theirs);
  expect(merged?.passwords?.map((p) => p.batch)).toEqual(["mine", "theirs"]); // used up there
  expect(key(merged?.organizer)).toEqual([...key(base.organizer), "imported"]);
  expect(merged).toMatchObject({ memberName: "Bea", pendingAdmit: { at: 5, event: "e" } });
  expect(merged?.heard).toEqual(["r", "m", "t"]);
  // The other device comes to the same.
  expect(same(mergeKept(base, theirs, mine)?.organizer, merged?.organizer)).toBe(true);
});

test("without a common version nothing that only one has is lost", () => {
  const one = keptOf(record({ heard: ["Bob"] }));
  const two = { ...one, organizer: [{ secret: "imported" }], rules: "r" };
  delete two.heard;
  const merged = mergeKept(undefined, one, two);
  expect(merged?.heard).toEqual(["Bob"]);
  expect(merged?.rules).toBe("r");
  expect(key(merged?.organizer).sort()).toEqual([...key(one.organizer), "imported"].sort());
});

test("a field taken away on one device stays away", () => {
  const base = keptOf(record({ pendingAdmit: { at: 1, event: "e" } }));
  const done = { ...base };
  delete done.pendingAdmit;
  expect(mergeKept(base, done, { ...base, rules: "r" })).toEqual({ ...done, rules: "r" });
  expect(mergeKept(base, { ...base, rules: "r" }, done)).toEqual({ ...done, rules: "r" });
});

test("two members of one group are never made into one", () => {
  const one = keptOf(record());
  expect(mergeKept(undefined, one, { ...one, seed: toB64u(randomBytes(32)) })).toBeUndefined();
  expect(mergeKept(one, one, { ...one, box: toB64u(randomBytes(32)) })).toBeUndefined();
});

test("both devices took another member since: what the former one had is no deletion", () => {
  const former = keptOf(record({ passwords: [{ batch: "old", codes: ["1"], at: 1 }] }));
  const now = { ...former, seed: toB64u(randomBytes(32)) };
  const bare = { ...now };
  delete bare.organizer;
  for (const [mine, theirs] of [
    [now, bare],
    [bare, now],
  ] as const) {
    const merged = mergeKept(former, mine, theirs);
    expect(key(merged?.organizer)).toEqual(key(former.organizer));
    expect(merged?.passwords).toEqual(former.passwords as NonNullable<KeptRecord["passwords"]>);
  }
});
