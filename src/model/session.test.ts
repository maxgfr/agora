import { afterAll, describe, expect, test } from "bun:test";
import { FakePC } from "../../test/fake-rtc";
import { MemoryBus } from "../../test/memory-transport";
import { serveApp } from "../../test/serve";
import { schnorrSign } from "../crypto/ristretto";
import { boxSeal } from "../crypto/seal";
import { randomBytes, toB64u } from "../lib/bytes";
import type { SignalConfig } from "../signal/mux";
import { createRequest } from "./author";
import { inviteFragment, parseInvite } from "./codes";
import { DOMAIN, type RequestEvent, requestContext, signedMessage } from "./events";
import { keptOf } from "./kept";
import { withOwn } from "./kept-merge";
import { foundGroup, type GroupRecord, GroupSession, joinRecord, type NetOptions } from "./session";
import { MemoryStore } from "./store";
import { inlineRingCheck } from "./verify";

const server = serveApp({ port: 0, dir: "/nonexistent" });
const relay = `ws://localhost:${server.port}/relay`;
afterAll(() => server.stop());

const relayOnly: SignalConfig = {
  nostr: { enabled: true, relays: [relay] },
  torrent: { enabled: false, trackers: [] },
};

async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function device(record: GroupRecord, net: Partial<NetOptions> = {}) {
  const store = new MemoryStore();
  const s = new GroupSession(
    record,
    store,
    {
      signal: relayOnly,
      iceServers: [],
      rtc: FakePC,
      maintenanceDelay: () => 10,
      peerDelay: () => 10,
      ...net,
    },
    { onRecord: (r) => void r },
  );
  return { s, store };
}

describe("sessions over a relay", () => {
  test("found, vouch, ticket, poll, vote: every device converges", async () => {
    const { record, genesis } = foundGroup({
      name: "Résidence",
      about: "",
      vouches: 1,
      organizer: true,
      memberName: "ada",
    });
    const a = device(record);
    await a.s.start();
    await a.s.publish(genesis);
    const inv = parseInvite(
      `https://x/#${inviteFragment({ secret: Uint8Array.from(Buffer.from(record.secret, "base64url")), genesisId: record.genesisId })}`,
    );
    expect(inv).not.toBeNull();
    if (!inv) return;

    // Bob joins with a vouch: Ada scans his card, his device admits itself.
    // Long and unique: a short name could turn up by chance in base64 ciphertext.
    const b = device(joinRecord(inv, "bob-the-neighbour"));
    await b.s.start();
    await until(() => b.s.view.value?.genesis?.name === "Résidence");
    await a.s.vouch(b.s.me.card);
    await until(() => !!b.s.view.value?.me);
    expect(b.s.view.value?.members.map((m) => m.name)).toEqual(["ada", "bob-the-neighbour"]);

    // Carol joins with a blind ticket, anonymously.
    const c = device(joinRecord(inv));
    await c.s.start();
    await until(() => !!c.s.view.value?.policy);
    const issuer = c.s.view.value?.policy?.issuers[0] as string;
    const request = c.s.requestTicket(issuer);
    const answer = a.s.signTicket(request);
    await c.s.acceptTicket(answer, 0);
    await until(() => !!c.s.view.value?.me && a.s.view.value?.members.length === 3);
    expect(a.s.view.value?.members.map((m) => m.via)).toEqual(["founder", "vouch", "ticket"]);
    expect(a.s.record.organizer?.[0]?.served).toBe(1);

    // A poll: everyone votes; Bob changes his mind.
    await until(() => b.s.view.value?.members.length === 3);
    const pid = await b.s.createPoll({
      q: "Repeindre le hall ?",
      options: ["oui", "non"],
      multi: false,
      closes: Date.now() + 3_600_000,
    });
    await until(() => [a, c].every((d) => d.s.view.value?.polls.length === 1));
    await a.s.vote(pid, [0]);
    await b.s.vote(pid, [0]);
    await c.s.vote(pid, [1]);
    await b.s.vote(pid, [1]);
    const done = (d: typeof a) => d.s.view.value?.polls[0]?.counts.join() === "1,2";
    await until(() => [a, b, c].every(done));
    expect(b.s.view.value?.polls[0]?.mine?.choice).toEqual([1]);
    expect(c.s.view.value?.polls[0]?.mine?.choice).toEqual([1]);

    // The relay only ever saw ciphertext under a random-looking tag.
    for (const ev of server.relay.seen) {
      expect(ev.content).not.toContain("Repeindre");
      expect(ev.content).not.toContain("bob-the-neighbour");
    }
    for (const d of [a, b, c]) d.s.close();
  }, 30_000);

  test("exclusion, then a new key the excluded member cannot read", async () => {
    const { record, genesis } = foundGroup({
      name: "G",
      about: "",
      vouches: 1,
      organizer: false,
      memberName: "a",
    });
    const a = device(record);
    await a.s.start();
    await a.s.publish(genesis);
    const inv = {
      secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
      genesisId: record.genesisId,
    };
    const others = ["b", "c", "x"].map((n) => device(joinRecord(inv, n)));
    for (const d of others) {
      await d.s.start();
      await until(() => !!d.s.view.value?.genesis);
      await a.s.vouch(d.s.me.card);
      await until(() => !!d.s.view.value?.me);
    }
    const [b, c, x] = others as [typeof a, typeof a, typeof a];
    await until(() => [a, b, c, x].every((d) => d.s.view.value?.members.length === 4));
    const closes = Date.now() + 1500;
    const mid = await a.s.createPoll({
      q: "Exclude x?",
      options: ["yes", "no"],
      multi: false,
      closes,
      exclude: x.s.me.card.key,
    });
    await until(() => [b, c].every((d) => d.s.view.value?.polls.length === 1));
    await a.s.vote(mid, [0]);
    await b.s.vote(mid, [0]);
    await c.s.vote(mid, [0]);
    await new Promise((r) => setTimeout(r, closes - Date.now() + 100));
    // Something new makes everyone fold again after the deadline.
    await b.s.createAction({
      title: "after",
      details: "",
      threshold: 1,
      closes: Date.now() + 60_000,
    });
    await until(() => a.s.view.value?.members.length === 3);
    // Someone rekeys (maintenance; several may, harmlessly), and new content uses a new key.
    await until(() =>
      [a, b, c].every((d) => !d.s.view.value?.needsRekey && (d.s.view.value?.keys.size ?? 0) >= 2),
    );
    await c.s.createAction({
      title: "secret plan",
      details: "",
      threshold: 1,
      closes: Date.now() + 60_000,
    });
    await until(
      () => a.s.view.value?.actions.some((x) => x.action.title === "secret plan") ?? false,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(x.s.view.value?.actions.some((y) => y.action.title === "secret plan")).toBe(false);
    expect(x.s.view.value?.me).toBeUndefined();
    for (const d of [a, b, c, x]) d.s.close();
  }, 30_000);
});

test("peers sync over WebRTC without any relay", async () => {
  const bus = new MemoryBus();
  // No relay for the log: only the swarm (signaling on an in-memory bus, fake WebRTC).
  const p2p = (): Partial<NetOptions> => ({
    signal: { nostr: { enabled: false, relays: [] }, torrent: { enabled: false, trackers: [] } },
    factory: bus.factory(),
    rtc: FakePC,
  });
  const { record, genesis } = foundGroup({
    name: "P2P",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "a",
  });
  const a = device(record, p2p());
  await a.s.start();
  await a.s.publish(genesis);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const b = device(joinRecord(inv, "b"), p2p());
  await b.s.start();
  await until(() => b.s.view.value?.genesis?.name === "P2P", 10_000);
  await a.s.vouch(b.s.me.card);
  await until(() => a.s.view.value?.members.length === 2, 10_000);
  expect(a.s.peers.value).toBe(1);
  a.s.close();
  b.s.close();
}, 20_000);

test("our own vote shows at once, even behind a backlog of signatures to check", async () => {
  const { record, genesis } = foundGroup({
    name: "Slow",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "a",
  });
  // A slow checker: 150 ms per ring signature, like a large group on a phone.
  const slow: NetOptions["ringCheck"] = async (job) => {
    await new Promise((r) => setTimeout(r, 150));
    return inlineRingCheck(job);
  };
  const a = device(record, { offline: true });
  await a.s.start();
  await a.s.publish(genesis);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const b = device(joinRecord(inv, "b"), { offline: true });
  await b.s.start();
  // Copy a's log to b by hand (offline), then let b in.
  const sync = async (from: typeof a, to: typeof a) => {
    for (const w of await from.store.wires(from.s.record.id)) await to.s.ingest(w, true);
  };
  await sync(a, b);
  await a.s.vouch(b.s.me.card);
  await sync(a, b);
  await until(() => !!b.s.view.value?.me);
  await sync(b, a);
  await until(() => a.s.view.value?.members.length === 2);
  const polls: string[] = [];
  for (let i = 0; i < 8; i++)
    polls.push(
      await a.s.createPoll({
        q: `Q${i}`,
        options: ["x", "y"],
        multi: false,
        closes: Date.now() + 3_600_000,
      }),
    );
  // c is a fresh device of b's: same member, empty verdict cache, slow checks.
  const c = device(b.s.record, { offline: true, ringCheck: slow });
  await c.s.start();
  await sync(a, c);
  await until(() => !!c.s.verifying.value);
  const started = Date.now();
  await until(() => (c.s.view.value?.polls.length ?? 0) > 0, 3000);
  await c.s.vote(c.s.view.value?.polls[0]?.id as string, [0]);
  // Shown well before the backlog (8 polls × 150 ms) is through.
  expect(c.s.view.value?.polls.find((p) => p.mine)).toBeDefined();
  expect(Date.now() - started).toBeLessThan(1000);
  expect(c.s.verifying.value).not.toBeNull();
  for (const d of [a, b, c]) d.s.close();
}, 20_000);

test("a newcomer asks a member by name; only that member sees it and vouches in one go", async () => {
  const { record, genesis } = foundGroup({
    name: "Ask",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "Ada",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const carol = device(joinRecord(inv, "carol"));
  await carol.s.start();
  await until(() => !!carol.s.view.value?.genesis);
  await a.s.vouch(carol.s.me.card);
  await until(() => !!carol.s.view.value?.me);

  const bob = device(joinRecord(inv, "bob-the-newcomer"));
  await bob.s.start();
  await until(() => bob.s.view.value?.members.length === 2);
  // Nobody by that name: nothing is sent, but it reads as sent (the form never says).
  expect(await bob.s.requestVouch("nobody")).toBe(0);
  // Typed by the newcomer, case and spaces aside.
  expect(await bob.s.requestVouch("  ada ")).toBe(1);
  expect(bob.s.record.asked).toEqual(["nobody", "ada"]);
  await until(() => a.s.requests.value.length === 1);
  expect(a.s.requests.value[0]?.card).toEqual(bob.s.me.card);
  // Carol, another member, sees nothing: the request is boxed to Ada.
  await new Promise((r) => setTimeout(r, 300));
  expect(carol.s.requests.value).toEqual([]);
  // The relay never saw bob's name.
  for (const ev of server.relay.seen) expect(ev.content).not.toContain("bob-the-newcomer");

  await a.s.vouch(a.s.requests.value[0]?.card as typeof bob.s.me.card);
  expect(a.s.requests.value).toEqual([]);
  await until(() => !!bob.s.view.value?.me);
  for (const d of [a, bob, carol]) d.s.close();
}, 20_000);

test("a request whose signature does not match its card is ignored", async () => {
  const { record, genesis } = foundGroup({
    name: "Forge",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "Ada",
  });
  const a = device(record, { offline: true });
  await a.s.start();
  await a.s.publish(genesis);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const mallory = device(joinRecord(inv, "mallory"), { offline: true });
  await mallory.s.start();
  for (const w of await a.store.wires(record.id)) await mallory.s.ingest(w, true);
  await until(() => mallory.s.view.value?.members.length === 1);
  // A request carrying someone else's card under mallory's signature.
  const victim = joinRecord(inv, "victim");
  const other = device(victim, { offline: true });
  // Mallory boxes the victim's card and signs the event correctly, but with her own key.
  const box = boxSeal(
    Buffer.from(a.s.me.boxKey, "base64url"),
    new TextEncoder().encode(JSON.stringify({ card: other.s.me.card })),
    requestContext(a.s.g.groupId),
  );
  const forged: RequestEvent = {
    t: "request",
    ts: Date.now(),
    to: a.s.me.card.box,
    box: Buffer.from(box).toString("base64url"),
    sig: "",
  };
  forged.sig = Buffer.from(
    schnorrSign(DOMAIN.pop, mallory.s.me.sign.secret, signedMessage(a.s.g.groupId, forged)),
  ).toString("base64url");
  await mallory.s.publish(forged);
  // The same request made properly does show (so the check above is what stops the forgery).
  await mallory.s.publish(
    createRequest(mallory.s.g, mallory.s.me, { box: a.s.me.card.box, boxKey: a.s.me.boxKey }),
  );
  for (const w of await mallory.store.wires(record.id)) await a.s.ingest(w, true);
  await until(() => a.s.requests.value.length === 1);
  expect(a.s.requests.value.map((r) => r.card.key)).toEqual([mallory.s.me.card.key]);
  for (const d of [a, mallory, other]) d.s.close();
});

test("entry passwords: made by the organizer, typed by newcomers, each good once", async () => {
  const { record, genesis } = foundGroup({
    name: "Passwords",
    about: "",
    vouches: 0,
    organizer: true,
    memberName: "Ada",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const passwords = await a.s.createPasswords(2);
  expect(a.s.record.passwords?.[0]?.codes).toEqual(passwords);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const b = device(joinRecord(inv));
  await b.s.start();
  await until(() => (b.s.view.value?.passBatches.length ?? 0) === 1);
  await expect(b.s.usePassword("ABCD-EFGH-JKMN", 0)).rejects.toThrow("unknown");
  await expect(b.s.usePassword("nope", 0)).rejects.toThrow("unknown");
  // Typed loosely: lower case, spaces.
  await b.s.usePassword((passwords[0] as string).toLowerCase().replaceAll("-", " "), 0);
  await until(() => !!b.s.view.value?.me && a.s.view.value?.members.length === 2);
  const c = device(joinRecord(inv));
  await c.s.start();
  await until(() => c.s.view.value?.passBatches[0]?.used === 1);
  await expect(c.s.usePassword(passwords[0] as string, 0)).rejects.toThrow("used");
  await c.s.usePassword(passwords[1] as string, 0);
  await until(() => a.s.view.value?.members.length === 3);
  expect(a.s.view.value?.passBatches[0]?.used).toBe(2);
  for (const d of [a, b, c]) d.s.close();
}, 20_000);

test("joining now (skipping the delay) keeps the password's proof", async () => {
  const { record, genesis } = foundGroup({
    name: "Now",
    about: "",
    vouches: 0,
    organizer: true,
    memberName: "Ada",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const [password] = await a.s.createPasswords(1);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const b = device(joinRecord(inv));
  await b.s.start();
  await until(() => (b.s.view.value?.passBatches.length ?? 0) === 1);
  await b.s.usePassword(password as string, 60_000);
  expect(b.s.record.pendingAdmit).toBeDefined();
  await b.s.admitNow();
  await until(() => !!b.s.view.value?.me && a.s.view.value?.members.length === 2);
  expect(b.s.record.pendingAdmit).toBeUndefined();
  for (const d of [a, b]) d.s.close();
}, 20_000);

test("an admission of another device of ours is left to it, then dropped once we are in", async () => {
  const { record, genesis } = foundGroup({
    name: "Two",
    about: "",
    vouches: 0,
    organizer: true,
    memberName: "Ada",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const [password] = await a.s.createPasswords(1);
  const joined = joinRecord({
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  });
  const phone = device(joined);
  await phone.s.start();
  await until(() => (phone.s.view.value?.passBatches.length ?? 0) === 1);
  await phone.s.usePassword(password as string, 1500);
  // As it comes to a laptop of the same member: due at the same time, it waits.
  const laptop = device({ ...phone.s.record, admitAfter: Date.now() + 4000 });
  let published = 0;
  const publish = laptop.s.publish.bind(laptop.s);
  laptop.s.publish = async (ev) => {
    if (ev.t === "admit") published++;
    return publish(ev);
  };
  await laptop.s.start();
  await until(() => !!laptop.s.view.value?.me);
  await until(() => !laptop.s.record.pendingAdmit);
  expect(laptop.s.record.admitAfter).toBeUndefined();
  expect(published).toBe(0);
  for (const d of [a, phone, laptop]) d.s.close();
}, 20_000);

test("restored from an old backup: an admission is not made twice", async () => {
  const { record, genesis } = foundGroup({
    name: "Late",
    about: "",
    vouches: 1,
    organizer: true,
    memberName: "Ada",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const [password] = await a.s.createPasswords(1);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const phone = device(joinRecord(inv));
  await phone.s.start();
  await until(() => (phone.s.view.value?.passBatches.length ?? 0) === 1);
  await phone.s.usePassword(password as string, 60_000);
  const { event } = phone.s.record.pendingAdmit as { event: string };
  const backup = { ...phone.s.record, pendingAdmit: { at: 1, event }, admitAfter: 1 };
  const bob = device(joinRecord(inv, "Bob"));
  await bob.s.start();
  await until(() => bob.s.view.value?.genesis?.name === "Late");
  const asked = { ...bob.s.record, admitAfter: 1 };
  await a.s.vouch(bob.s.me.card);
  await until(() => !!bob.s.view.value?.me);
  await phone.s.admitNow();
  await until(() => !!phone.s.view.value?.me);
  // The time to wait is long over, and what the relay has comes only after the start.
  for (const from of [backup, asked]) {
    const again = device(from);
    let admissions = 0;
    const publish = again.s.publish.bind(again.s);
    again.s.publish = async (ev) => {
      if (ev.t === "admit") admissions++;
      return publish(ev);
    };
    await again.s.start();
    await until(() => !!again.s.view.value?.me);
    await until(() => !again.s.record.pendingAdmit);
    expect(admissions).toBe(0);
    again.s.close();
  }
  for (const d of [a, phone, bob]) d.s.close();
}, 30_000);

test("restored, and never published: it goes out once the relays' history is in", async () => {
  const { record, genesis } = foundGroup({
    name: "Due",
    about: "",
    vouches: 0,
    organizer: true,
    memberName: "Ada",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const [password] = await a.s.createPasswords(1);
  const phone = device(
    joinRecord({
      secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
      genesisId: record.genesisId,
    }),
  );
  await phone.s.start();
  await until(() => (phone.s.view.value?.passBatches.length ?? 0) === 1);
  await phone.s.usePassword(password as string, 60_000);
  phone.s.close();
  const pendingAdmit = { at: 1, event: phone.s.record.pendingAdmit?.event as string };
  const again = device({ ...phone.s.record, pendingAdmit, admitAfter: 1 });
  await again.s.start();
  await until(() => (again.s.view.value?.passBatches.length ?? 0) === 1);
  await new Promise((r) => setTimeout(r, 300));
  expect(again.s.view.value?.me).toBeFalsy();
  // As after a minute online.
  const inside = again.s as unknown as { updateRecord(p: object): void; schedule(): void };
  inside.updateRecord({ syncedAt: 1 });
  inside.schedule();
  await until(() => !!again.s.view.value?.me);
  for (const d of [a, again]) d.s.close();
}, 20_000);

test("closed while it reads what is stored, a session does nothing after", async () => {
  const { record } = foundGroup({
    name: "Shut",
    about: "",
    vouches: 0,
    organizer: true,
    memberName: "Ada",
  });
  const store = new MemoryStore();
  let read = () => {};
  store.wires = () => new Promise((resolve) => (read = () => resolve([])));
  const s = new GroupSession(
    { ...record, pendingAdmit: { at: 1, event: "{}" } },
    store,
    { signal: relayOnly, iceServers: [], rtc: FakePC, offline: true },
    { onRecord: () => {} },
  );
  let tried = 0;
  (s as unknown as { publishPending: () => void }).publishPending = () => tried++;
  const starting = s.start();
  await new Promise((r) => setTimeout(r, 10));
  s.close();
  read();
  await starting;
  await new Promise((r) => setTimeout(r, 30));
  expect(tried).toBe(0);
}, 10_000);

test("enough vouches read before the rest is: no admission is made on them", async () => {
  const { record, genesis } = foundGroup({
    name: "Replay",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "Ada",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const bob = device(
    joinRecord(
      {
        secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
        genesisId: record.genesisId,
      },
      "Bob",
    ),
  );
  await bob.s.start();
  await until(() => bob.s.view.value?.genesis?.name === "Replay");
  await a.s.vouch(bob.s.me.card);
  await until(() => !!bob.s.view.value?.me);
  await new Promise((r) => setTimeout(r, 300));
  for (const d of [a, bob]) d.s.close();
  const all = await bob.store.wires(record.id);
  for (const end of ["read", "closed"]) {
    const s = new GroupSession(
      bob.s.record,
      new MemoryStore(),
      { signal: relayOnly, iceServers: [], rtc: FakePC, offline: true },
      { onRecord: () => {} },
    );
    let admissions = 0;
    s.publish = async (ev) => {
      if (ev.t === "admit") admissions++;
      return "";
    };
    // The storage gives them one by one, the admission last.
    const inside = s as unknown as { tryOpen(wire: string): boolean; events: Map<string, object> };
    const admission: string[] = [];
    for (const wire of all) {
      await s.ingest(wire, false);
      const [id, ev] = [...inside.events].at(-1) ?? [];
      if (id && (ev as { t: string; by?: string }).t === "admit") {
        inside.events.delete(id);
        admission.push(wire);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(admission.length).toBe(1);
    expect(s.vouches.value.length).toBe(1);
    if (end === "closed") s.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(admissions).toBe(0);
    s.close();
  }
}, 20_000);

test("a device online for a moment only is not up to date a minute later", async () => {
  const own = serveApp({ port: 0, dir: "/nonexistent" });
  const { record } = foundGroup({
    name: "Tunnel",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "Ada",
  });
  const d = device(record, {
    signal: {
      nostr: { enabled: true, relays: [`ws://localhost:${own.port}/relay`] },
      torrent: { enabled: false, trackers: [] },
    },
  });
  await d.s.start();
  const inside = d.s as unknown as { syncTimer?: unknown };
  await until(() => !!inside.syncTimer);
  await own.stop();
  await until(() => !inside.syncTimer);
  d.s.close();
}, 20_000);

test("an anonymous event is stored only once the device knows not to tell peers", async () => {
  const { record, genesis } = foundGroup({
    name: "Full",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "Ada",
  });
  let answer: Promise<boolean> | undefined;
  const store = new MemoryStore();
  const s = new GroupSession(
    record,
    store,
    { signal: relayOnly, iceServers: [], rtc: FakePC },
    { onRecord: () => answer },
  );
  await s.start();
  await s.publish(genesis);
  const poll = {
    q: "Paint?",
    options: ["yes", "no"],
    multi: false,
    closes: Date.now() + 3_600_000,
  };
  answer = Promise.resolve(true);
  await s.createPoll(poll);
  const before = (await store.wires(record.id)).length;
  answer = Promise.resolve(false); // the browser refuses to save the record
  await s.createPoll({ ...poll, q: "Again?" });
  expect(s.view.value?.polls.length).toBe(2);
  expect((await store.wires(record.id)).length).toBe(before);
  s.close();
}, 10_000);

test("a vote its member never got out is not told to peers by the one who takes the place", async () => {
  const { record, genesis } = foundGroup({
    name: "Swap",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "Ada",
  });
  // No relay answers: the vote waits.
  const down: SignalConfig = {
    nostr: { enabled: true, relays: ["ws://localhost:1/none"] },
    torrent: { enabled: false, trackers: [] },
  };
  const ada = device(record, { signal: down });
  await ada.s.start();
  await ada.s.publish(genesis);
  const poll = await ada.s.createPoll({
    q: "Paint?",
    options: ["yes", "no"],
    multi: false,
    closes: Date.now() + 3_600_000,
  });
  await ada.s.vote(poll, [0]);
  ada.s.close();
  const unsent = ada.s.record.unsent ?? [];
  expect(unsent.length).toBeGreaterThan(1);
  // The same group, as another member of it (a conflict settled for the other device's).
  const other = { ...keptOf(ada.s.record), seed: toB64u(randomBytes(32)) };
  const next = new GroupSession(
    withOwn(other, ada.s.record),
    ada.store,
    { signal: down, iceServers: [], rtc: FakePC, offline: true },
    { onRecord: () => {} },
  );
  await next.start();
  expect(next.view.value?.genesis?.name).toBe("Swap");
  const { wires } = next as unknown as { wires: Map<string, string> }; // what peers are offered
  expect(unsent.filter((id) => wires.has(id))).toEqual([]);
  expect(next.view.value?.polls.length).toBe(0);
  // Had they gone out after all, the network brings them back.
  for (const wire of await ada.store.wires(record.id)) await next.ingest(wire, true);
  expect(unsent.filter((id) => wires.has(id))).toEqual(unsent);
  expect(next.record.dropped).toEqual([]); // and they are still there after a restart
  next.close();
}, 10_000);

/** Bob is let in by Ada; then what each did goes to the other by hand (no network). */
async function pair(rules: 1 | 2, vouches = 1) {
  const { record, genesis } = foundGroup({
    name: "Pair",
    about: "",
    vouches,
    organizer: false,
    memberName: "ada",
    rules,
  });
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const all: ReturnType<typeof device>[] = [];
  const sync = async () => {
    for (const from of all)
      for (const to of all)
        if (from !== to)
          for (const w of await from.store.wires(record.id)) await to.s.ingest(w, true);
    await new Promise((r) => setTimeout(r, 50));
  };
  const join = async (name: string, by: typeof all) => {
    const d = device(joinRecord(inv, name), { offline: true });
    await d.s.start();
    all.push(d);
    await sync();
    for (const v of by) await v.s.vouch(d.s.me.card);
    await sync();
    return d;
  };
  const a = device(record, { offline: true });
  await a.s.start();
  await a.s.publish(genesis);
  all.push(a);
  const b = await join("bob", [a]);
  await until(() => !!b.s.view.value?.me);
  await sync();
  return { a, b, all, sync, join, close: () => all.forEach((d) => void d.s.close()) };
}
const members = (d: ReturnType<typeof device>) => d.s.view.value?.members.map((m) => m.name).join();

test("one vouch is enough where the group says so: another member's device witnesses it", async () => {
  const w = await pair(2);
  const c = await w.join("carol", [w.a]);
  // Ada's word alone does not let her in, whatever the group's size when it is dated.
  expect(c.s.view.value?.me).toBeUndefined();
  expect(c.s.vouchesNeeded()).toBe(2);
  await w.b.s.maintain();
  await w.sync();
  await w.sync();
  for (const d of w.all) expect(members(d)).toBe("ada,bob,carol");
  // Bob was let in by Ada alone: Carol's device witnesses him, once.
  await c.s.maintain();
  await w.sync();
  expect(w.a.s.view.value?.members.some((m) => m.unwitnessed)).toBe(false);
  const before = (await c.store.wires(c.s.record.id)).length;
  for (const d of w.all) await d.s.maintain();
  expect((await c.store.wires(c.s.record.id)).length).toBe(before);
  w.close();
});

test("where two vouches are asked for, no device gives one by itself", async () => {
  const w = await pair(2, 2);
  const c = await w.join("carol", [w.a]);
  await w.b.s.maintain();
  await w.sync();
  expect(c.s.view.value?.me).toBeUndefined();
  await w.b.s.vouch(c.s.me.card);
  await w.sync();
  await w.sync();
  expect(members(w.a)).toBe("ada,bob,carol");
  w.close();
});

test("a founder alone lets one person in at a time", async () => {
  const w = await pair(2);
  const alone = foundGroup({ name: "x", about: "", vouches: 1, organizer: false, memberName: "a" });
  const a = device(alone.record, { offline: true });
  await a.s.start();
  await a.s.publish(alone.genesis);
  const first = await a.s.vouch(w.a.s.me.card);
  const second = await a.s.vouch(w.b.s.me.card);
  const of = (id: string) => {
    const ev = (a.s as unknown as { events: Map<string, { of?: string[] }> }).events.get(id);
    return ev?.of;
  };
  expect(of(first)).toEqual([a.s.me.card.key]);
  expect(of(second)).toBeUndefined();
  a.s.close();
  w.close();
});

test("an older group keeps its rules until its founder moves it; everyone follows", async () => {
  const w = await pair(1);
  const c = await w.join("carol", [w.a]);
  await w.sync();
  expect(members(w.b)).toBe("ada,bob,carol");
  await w.b.s.createPoll({
    q: "Before?",
    options: ["x", "y"],
    multi: false,
    closes: Date.now() + 60_000,
  });
  await w.sync();
  await expect(w.b.s.moveToSecondRules()).rejects.toThrow("only the founder");
  await w.a.s.moveToSecondRules();
  await w.sync();
  // It takes everyone's device: Bob's agrees, and Carol's is missing.
  await w.b.s.maintain();
  await w.sync();
  for (const d of w.all) {
    expect(d.s.view.value?.rules).toBe(1);
    expect(d.s.pendingMove.value?.missing).toEqual([c.s.me.card.key]);
  }
  await c.s.maintain();
  await w.sync();
  // Everyone agreed: ada's device says so, then most of them.
  await w.a.s.maintain();
  await w.sync();
  for (const d of w.all) {
    expect(d.s.view.value?.rules).toBe(1);
    expect(d.s.pendingMove.value?.missing).toEqual([]);
  }
  await w.b.s.maintain();
  await w.sync();
  for (const d of w.all) {
    expect(d.s.view.value?.rules).toBe(2);
    expect(d.s.record.rules).toBe(d.s.view.value?.rulesId as string);
    expect(d.s.pendingMove.value).toBeNull();
    expect(members(d)).toBe("ada,bob,carol");
    expect(d.s.view.value?.polls.map((p) => p.poll.q)).toEqual(["Before?"]);
  }
  w.close();
});

test("a vote reaches relays before any peer, and waits for one", async () => {
  const bus = new MemoryBus();
  const both: Partial<NetOptions> = {
    factory: bus.factory(),
    rtc: FakePC,
    peerDelay: () => 60_000,
  };
  const { record, genesis } = foundGroup({
    name: "Relay first",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "a",
  });
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  // Ada's relay is down; Bob has none. They are connected to each other.
  const down = `ws://localhost:1/relay`;
  const cfg = (relays: string[]): SignalConfig => ({
    nostr: { enabled: relays.length > 0, relays },
    torrent: { enabled: false, trackers: [] },
  });
  const a = device(record, { ...both, signal: cfg([down]) });
  await a.s.start();
  await a.s.publish(genesis);
  const b = device(joinRecord(inv, "b"), { ...both, signal: cfg([]) });
  await b.s.start();
  await until(() => !!b.s.view.value?.genesis, 10_000);
  // What Ada signs by name goes straight to her peers.
  await a.s.vouch(b.s.me.card);
  await until(() => a.s.view.value?.members.length === 2, 10_000);
  const poll = await a.s.createPoll({
    q: "Whose?",
    options: ["x", "y"],
    multi: false,
    closes: Date.now() + 60_000,
  });
  await a.s.vote(poll, [0]);
  await new Promise((r) => setTimeout(r, 500));
  expect(a.s.waiting.value).toBe(2);
  expect(a.s.record.unsent).toHaveLength(2);
  expect(b.s.view.value?.polls).toEqual([]);
  a.s.close();
  // Nor does a peer that connects later learn they exist; and nothing is lost: with a relay, they go.
  const again = device(a.s.record, { ...both, signal: relayOnly });
  for (const w of await a.store.wires(record.id)) await again.store.addWire(record.id, w, w);
  await again.s.start();
  await until(() => again.s.waiting.value === 0);
  await until(() => again.s.peers.value === 1, 10_000);
  await new Promise((r) => setTimeout(r, 300));
  expect(b.s.view.value?.polls).toEqual([]);
  const c = device(b.s.record, { signal: relayOnly });
  for (const w of await b.store.wires(record.id)) await c.store.addWire(record.id, w, w);
  await c.s.start();
  await until(() => c.s.view.value?.polls[0]?.voters === 1);
  for (const d of [again, b, c]) d.s.close();
}, 40_000);

/** Ada, who has the test relay, and bob, who has none and is connected to her. */
async function besideRelay(peerDelay: number) {
  const bus = new MemoryBus();
  const both: Partial<NetOptions> = {
    factory: bus.factory(),
    rtc: FakePC,
    peerDelay: () => peerDelay,
  };
  const { record, genesis } = foundGroup({
    name: "Beside",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "a",
  });
  const a = device(record, both);
  await a.s.start();
  await a.s.publish(genesis);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const none: SignalConfig = {
    nostr: { enabled: false, relays: [] },
    torrent: { enabled: false, trackers: [] },
  };
  const b = device(joinRecord(inv, "b"), { ...both, signal: none });
  await b.s.start();
  await until(() => a.s.peers.value === 1 && !!b.s.view.value?.genesis, 10_000);
  return { a, b, close: () => [a, b].forEach((d) => void d.s.close()) };
}
const lunch = () => ({
  q: "Lunch?",
  options: ["x", "y"],
  multi: false,
  closes: Date.now() + 60_000,
});

test("a vote that comes back from someone else still goes to who is only connected to us", async () => {
  const w = await besideRelay(500);
  await w.a.s.createPoll(lunch());
  // Someone had it from the relay, and passes it on before ada's device does.
  for (const wire of await w.a.store.wires(w.a.s.record.id)) await w.a.s.ingest(wire, true);
  expect(w.b.s.view.value?.polls).toEqual([]);
  await until(() => w.b.s.view.value?.polls.length === 1, 5000);
  expect(w.a.s.waiting.value).toBe(0);
  w.close();
}, 20_000);

test("only what no relay took is sent to peers when the member asks for it", async () => {
  const w = await besideRelay(60_000);
  await w.a.s.createPoll(lunch());
  await until(() => !w.a.s.record.unsent && w.a.s.waiting.value === 0);
  // From now on the relay takes nothing.
  const { nostr } = w.a.s as unknown as { nostr: { send: () => void } };
  nostr.send = () => {};
  await w.a.s.createAction({
    title: "Walk out",
    details: "",
    threshold: 1,
    closes: Date.now() + 60_000,
  });
  expect(w.a.s.waiting.value).toBe(1);
  w.a.s.sendToPeers();
  await until(() => w.b.s.view.value?.actions.length === 1);
  await new Promise((r) => setTimeout(r, 300));
  expect(w.b.s.view.value?.polls).toEqual([]);
  w.close();
}, 20_000);

test("with every relay down, votes wait until the member says to send them to peers", async () => {
  const bus = new MemoryBus();
  const both: Partial<NetOptions> = { factory: bus.factory(), rtc: FakePC };
  const { record, genesis } = foundGroup({
    name: "Down",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "a",
  });
  const cfg = (relays: string[]): SignalConfig => ({
    nostr: { enabled: relays.length > 0, relays },
    torrent: { enabled: false, trackers: [] },
  });
  const a = device(record, { ...both, signal: cfg(["ws://localhost:1/relay"]) });
  await a.s.start();
  await a.s.publish(genesis);
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const b = device(joinRecord(inv, "b"), { ...both, signal: cfg([]) });
  await b.s.start();
  await until(() => a.s.peers.value === 1 && !!b.s.view.value?.genesis, 10_000);
  const poll = await a.s.createPoll({
    q: "Heard?",
    options: ["x", "y"],
    multi: false,
    closes: Date.now() + 60_000,
  });
  await a.s.vote(poll, [0]);
  await new Promise((r) => setTimeout(r, 300));
  expect(a.s.waiting.value).toBe(2);
  expect(b.s.view.value?.polls).toEqual([]);
  a.s.sendToPeers();
  await until(() => b.s.view.value?.polls[0]?.voters === 1);
  expect(a.s.waiting.value).toBe(0);
  // Still due to a relay, for the members who are not there.
  expect(a.s.record.unsent).toHaveLength(2);
  for (const d of [a, b]) d.s.close();
}, 20_000);

test("what was signed by name with no network reaches the relay later, even after a reload", async () => {
  const { record, genesis } = foundGroup({
    name: "In the basement",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "a",
  });
  const down: SignalConfig = {
    ...relayOnly,
    nostr: { enabled: true, relays: ["ws://localhost:1"] },
  };
  const a = device(record, { signal: down });
  await a.s.start();
  await a.s.publish(genesis);
  // Nothing of it is a vote waiting for a relay.
  expect(a.s.waiting.value).toBe(0);
  a.s.close();
  const inv = {
    secret: Uint8Array.from(Buffer.from(record.secret, "base64url")),
    genesisId: record.genesisId,
  };
  const again = device(a.s.record);
  for (const w of await a.store.wires(record.id)) await again.store.addWire(record.id, w, w);
  await again.s.start();
  await until(() => again.s.relays.value?.state === "online");
  await new Promise((r) => setTimeout(r, 300));
  // The relay has it: it is not sent again.
  expect(again.s.record.unsentNamed).toBeUndefined();
  again.s.close();
  // Ada is gone: whoever opens her invitation has the group from the relay.
  const b = device(joinRecord(inv, "b"));
  await b.s.start();
  await until(() => b.s.view.value?.genesis?.name === "In the basement");
  b.s.close();
}, 20_000);

test("a device that cannot read what it stored asks the relays for all of it", async () => {
  const { record, genesis } = foundGroup({
    name: "Old club",
    about: "",
    vouches: 1,
    organizer: false,
    memberName: "a",
  });
  const a = device(record);
  await a.s.start();
  await a.s.publish(genesis);
  const [wire] = await a.store.wires(record.id);
  await until(() => server.relay.stored.some((e) => e.content === wire));
  a.s.close();
  // All of it is a month old, and the device was up to date yesterday.
  for (const e of server.relay.stored) e.created_at -= 30 * 86_400;
  const store = new MemoryStore();
  store.wires = () => Promise.reject(new Error("events: storage did not answer"));
  const s = new GroupSession(
    { ...a.s.record, syncedAt: Math.floor(Date.now() / 1000) - 86_400 },
    store,
    { signal: relayOnly, iceServers: [], rtc: FakePC },
    { onRecord: () => {} },
  );
  await s.start();
  expect(s.storageFailed.value).toBe(true);
  await until(() => s.view.value?.genesis?.name === "Old club", 3000);
  s.close();
}, 20_000);
