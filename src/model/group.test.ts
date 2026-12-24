import { describe, expect, test } from "bun:test";
import { newIssuer, signBlinded, unblind } from "../crypto/blind";
import { schnorrSign } from "../crypto/ristretto";
import { boxKeyPair, groupKeys, keyId, MAX_PLAINTEXT, pad } from "../crypto/seal";
import { type Bytes, randomBytes, toB64u, utf8 } from "../lib/bytes";
import {
  createAction,
  createAdmit,
  createGenesis,
  createKeyEvents,
  createPassBatch,
  createPledge,
  createPoll,
  createVote,
  type Me,
  meFromKeys,
  newMe,
  normalizePassword,
  passProof,
  ticketRequest,
  vouchFor,
} from "./author";
import {
  type AgoraEvent,
  DOMAIN,
  eventId,
  MAX_KEY_BOXES,
  MAX_PAST,
  MAX_VOUCHES,
  type Policy,
  type Poll,
  parseEvent,
  signedMessage,
} from "./events";
import { currentRing, fold } from "./group";
import { Verifier } from "./verify";

const HOUR = 3_600_000;

const recipient = (m: Me) => ({ box: m.card.box, boxKey: m.boxKey });

/** A group made under the first rules, in memory: events, verification, fold. */
function world(policy: Policy, t0 = 1_000_000) {
  const g = groupKeys(randomBytes(32));
  const founder = newMe("ada");
  const events = new Map<string, AgoraEvent>();
  const add = (ev: AgoraEvent) => {
    const id = eventId(ev);
    events.set(id, ev);
    return id;
  };
  const genesisId = add(
    createGenesis(g, founder, { name: "Club", about: "", policy, rules: 1 }, t0),
  );
  const view = async (me: Me = founder, now = t0 + 10 * HOUR) => {
    const valid = await new Verifier(g.groupId).run(events);
    return fold(g, genesisId, events, valid, me, now);
  };
  return { g, founder, events, add, view, genesisId };
}

describe("admission", () => {
  test("vouching: k vouches, capped by the roster size", async () => {
    const w = world({ vouches: 2, issuers: [] });
    const bob = newMe("bob");
    // One member so far: one vouch is enough.
    w.add(createAdmit(w.g, bob, { vouches: [vouchFor(w.g, w.founder, bob.card)] }, 2_000_000));
    expect((await w.view()).members.map((m) => m.name)).toEqual(["ada", "bob"]);
    // Two members now: carol needs both.
    const carol = newMe("carol");
    w.add(createAdmit(w.g, carol, { vouches: [vouchFor(w.g, w.founder, carol.card)] }, 3_000_000));
    expect((await w.view()).members).toHaveLength(2);
    const dan = newMe("dan");
    w.add(
      createAdmit(
        w.g,
        dan,
        { vouches: [vouchFor(w.g, w.founder, dan.card), vouchFor(w.g, bob, dan.card)] },
        4_000_000,
      ),
    );
    const v = await w.view();
    expect(v.members.map((m) => m.name)).toEqual(["ada", "bob", "dan"]);
    expect(v.members[2]?.vouchedBy.sort()).toEqual([w.founder.card.key, bob.card.key].sort());
  });

  test("a vouch from an outsider, or a forged one, does not count", async () => {
    const w = world({ vouches: 1, issuers: [] });
    const eve = newMe("eve");
    const mallory = newMe("mallory");
    w.add(createAdmit(w.g, mallory, { vouches: [vouchFor(w.g, eve, mallory.card)] }, 2_000_000));
    // A vouch signed for someone else's card.
    const bob = newMe("bob");
    const stolen = vouchFor(w.g, w.founder, bob.card);
    w.add(createAdmit(w.g, newMe("bob"), { vouches: [stolen] }, 2_100_000));
    expect((await w.view()).members).toHaveLength(1);
  });

  test("blind tickets admit anonymously; another organizer's do not", async () => {
    const org = newIssuer();
    const w = world({ vouches: 0, issuers: [toB64u(org.pub)] });
    const anon = newMe();
    const req = ticketRequest(w.g, anon);
    const sig = unblind(
      signBlinded(org.secret, req.request),
      req.factor,
      w.g.groupId,
      anon.sign.pub,
      org.pub,
    );
    w.add(
      createAdmit(
        w.g,
        anon,
        { vouches: [], ticket: { issuer: toB64u(org.pub), sig: toB64u(sig) } },
        2_000_000,
      ),
    );
    const rogue = newIssuer();
    const other = newMe();
    const req2 = ticketRequest(w.g, other);
    const sig2 = unblind(
      signBlinded(rogue.secret, req2.request),
      req2.factor,
      w.g.groupId,
      other.sign.pub,
      rogue.pub,
    );
    w.add(
      createAdmit(
        w.g,
        other,
        { vouches: [], ticket: { issuer: toB64u(rogue.pub), sig: toB64u(sig2) } },
        2_100_000,
      ),
    );
    const v = await w.view();
    expect(v.members).toHaveLength(2);
    expect(v.members[1]?.via).toBe("ticket");
    expect(v.members[1]?.name).toBeUndefined();
  });

  test("vouching off: vouches alone do not admit", async () => {
    const org = newIssuer();
    const w = world({ vouches: 0, issuers: [toB64u(org.pub)] });
    const bob = newMe("bob");
    w.add(createAdmit(w.g, bob, { vouches: [vouchFor(w.g, w.founder, bob.card)] }, 2_000_000));
    expect((await w.view()).members).toHaveLength(1);
  });
});

describe("pqbox box keys", () => {
  test("an admission whose box key is not the card's, or not a pqbox key, does not count", async () => {
    const w = world({ vouches: 1, issuers: [] });
    // The card names one key, the admission publishes another (re-signed, so only that differs).
    const bob = newMe("bob");
    const swapped = createAdmit(
      w.g,
      bob,
      { vouches: [vouchFor(w.g, w.founder, bob.card)] },
      2_000_000,
    );
    swapped.boxKey = toB64u(boxKeyPair().pub);
    swapped.sig = toB64u(
      schnorrSign(DOMAIN.pop, bob.sign.secret, signedMessage(w.g.groupId, swapped)),
    );
    w.add(swapped);
    // The digest matches, but the bytes are not a pqbox-max KEM key.
    const junk = meFromKeys(randomBytes(32), {
      secret: randomBytes(118),
      pub: Uint8Array.from(boxKeyPair().pub).fill(7, 6),
    });
    w.add(createAdmit(w.g, junk, { vouches: [vouchFor(w.g, w.founder, junk.card)] }, 2_000_001));
    expect((await w.view()).members.map((m) => m.key)).toEqual([w.founder.card.key]);
    // The same admissions made properly count.
    const carol = newMe("carol");
    w.add(createAdmit(w.g, carol, { vouches: [vouchFor(w.g, w.founder, carol.card)] }, 2_000_002));
    const v = await w.view();
    expect(v.members.map((m) => m.key)).toEqual([w.founder.card.key, carol.card.key]);
    expect(v.members[1]?.boxKey).toBe(carol.boxKey);
  });

  test("a genesis whose box key is not the founder's is not a group", async () => {
    const g = groupKeys(randomBytes(32));
    const ada = newMe("ada");
    const ev = createGenesis(g, ada, {
      name: "Club",
      about: "",
      policy: { vouches: 1, issuers: [] },
    });
    ev.boxKey = toB64u(boxKeyPair().pub);
    ev.sig = toB64u(schnorrSign(DOMAIN.pop, ada.sign.secret, signedMessage(g.groupId, ev)));
    const events = new Map<string, AgoraEvent>([[eventId(ev), ev]]);
    const valid = await new Verifier(g.groupId).run(events);
    expect(valid.size).toBe(0);
    expect(fold(g, eventId(ev), events, valid, ada).genesis).toBeUndefined();
  });
});

/** A group of `n` members (founder first), all admitted by the founder. */
async function club(n: number) {
  const w = world({ vouches: 1, issuers: [] });
  const people = [w.founder];
  for (let i = 1; i < n; i++) {
    const p = newMe(`m${i}`);
    w.add(createAdmit(w.g, p, { vouches: [vouchFor(w.g, w.founder, p.card)] }, 1_000_000 + i));
    people.push(p);
  }
  const ring = currentRing(await w.view());
  return { ...w, people, ring };
}

describe("polls", () => {
  test("one member, one vote; the last vote of a member counts", async () => {
    const c = await club(4);
    const [a, b, d] = c.people as [Me, Me, Me, Me];
    const opts = { q: "Pizza?", options: ["yes", "no"], multi: false, closes: 5 * HOUR };
    const poll = createPoll(c.g, b, c.ring, opts, 2 * HOUR);
    const pid = c.add(poll);
    c.add(createVote(c.g, a, poll, pid, [0], 0, 3 * HOUR));
    c.add(createVote(c.g, b, poll, pid, [0], 0, 3 * HOUR));
    // b changes their mind, and a's duplicate does not count twice.
    c.add(createVote(c.g, b, poll, pid, [1], 1, 3 * HOUR + 1));
    c.add(createVote(c.g, a, poll, pid, [0], 0, 3 * HOUR + 2));
    c.add(createVote(c.g, d, poll, pid, [1], 0, 3 * HOUR));
    const v = await c.view(b);
    const pv = v.polls[0];
    expect(pv?.counts).toEqual([1, 2]);
    expect(pv?.voters).toBe(3);
    expect(pv?.mine).toEqual({ choice: [1], seq: 1 });
    // Every device counts the same.
    expect((await c.view(a)).polls[0]?.counts).toEqual([1, 2]);
  });

  test("votes after closing, from outside the ring, or for a bad option are ignored", async () => {
    const c = await club(3);
    const [a, b] = c.people as [Me, Me, Me];
    const poll = createPoll(
      c.g,
      a,
      c.ring,
      { q: "?", options: ["x", "y"], multi: false, closes: 5 * HOUR },
      2 * HOUR,
    );
    const pid = c.add(poll);
    c.add(createVote(c.g, a, poll, pid, [0], 0, 6 * HOUR));
    const outsider = newMe("o");
    const fake: Poll = { ...poll, ring: [...poll.ring, outsider.card.key].sort() };
    c.add(createVote(c.g, outsider, fake, pid, [1], 0, 3 * HOUR));
    const bad = createVote(c.g, b, poll, pid, [0], 0, 3 * HOUR);
    c.add({ ...bad, choice: [5] });
    const pv = (await c.view()).polls[0];
    expect(pv?.voters).toBe(0);
  });

  test("a poll whose ring holds a non-member is dropped", async () => {
    const c = await club(2);
    const sybil = newMe("sybil");
    const ring = [...c.ring, sybil.card.key].sort();
    c.add(
      createPoll(
        c.g,
        sybil,
        ring,
        { q: "?", options: ["x", "y"], multi: false, closes: 5 * HOUR },
        2 * HOUR,
      ),
    );
    expect((await c.view()).polls).toHaveLength(0);
  });

  test("multiple choice", async () => {
    const c = await club(2);
    const [a, b] = c.people as [Me, Me];
    const poll = createPoll(
      c.g,
      a,
      c.ring,
      { q: "When?", options: ["mon", "tue", "wed"], multi: true, closes: 5 * HOUR },
      2 * HOUR,
    );
    const pid = c.add(poll);
    c.add(createVote(c.g, a, poll, pid, [0, 2], 0, 3 * HOUR));
    c.add(createVote(c.g, b, poll, pid, [2], 0, 3 * HOUR));
    expect((await c.view()).polls[0]?.counts).toEqual([1, 0, 2]);
  });
});

describe("actions", () => {
  test("an action is on once enough members pledge; withdrawals count", async () => {
    const c = await club(4);
    const [a, b, d] = c.people as [Me, Me, Me, Me];
    const action = createAction(
      c.g,
      a,
      c.ring,
      { title: "Strike", details: "", threshold: 2, closes: 9 * HOUR },
      2 * HOUR,
    );
    const id = c.add(action);
    c.add(createPledge(c.g, a, action, id, true, 0, 3 * HOUR));
    expect((await c.view()).actions[0]?.reached).toBe(false);
    c.add(createPledge(c.g, b, action, id, true, 0, 3 * HOUR));
    expect((await c.view()).actions[0]?.reached).toBe(true);
    c.add(createPledge(c.g, b, action, id, false, 1, 4 * HOUR));
    c.add(createPledge(c.g, d, action, id, true, 0, 4 * HOUR));
    const av = (await c.view(b)).actions[0];
    expect(av?.pledged).toBe(2);
    expect(av?.mine).toEqual({ on: false, seq: 1 });
  });
});

describe("exclusion and keys", () => {
  test("a motion passed by a majority excludes, then a rekey leaves them out", async () => {
    const c = await club(4);
    const [a, b, d, x] = c.people as [Me, Me, Me, Me];
    const motion = createPoll(
      c.g,
      a,
      c.ring,
      {
        q: "Exclude m3?",
        options: ["yes", "no"],
        multi: false,
        closes: 5 * HOUR,
        exclude: x.card.key,
      },
      2 * HOUR,
    );
    const mid = c.add(motion);
    for (const p of [a, b, d]) c.add(createVote(c.g, p, motion, mid, [0], 0, 3 * HOUR));
    // Not closed yet.
    expect((await c.view(a, 4 * HOUR)).members).toHaveLength(4);
    let v = await c.view(a, 6 * HOUR);
    expect(v.members).toHaveLength(3);
    expect(v.excluded[0]?.key).toBe(x.card.key);
    expect(v.needsRekey).toBe(true);
    // a rekeys for the remaining members.
    const key = randomBytes(32);
    for (const ev of createKeyEvents(c.g, a, key, v.members, 7 * HOUR)) c.add(ev);
    v = await c.view(b, 8 * HOUR);
    expect(v.needsRekey).toBe(false);
    expect(v.writeKey).toEqual(key);
    expect(v.keys.has(keyId(key))).toBe(true);
    const vx = await c.view(x, 8 * HOUR);
    expect(vx.me).toBeUndefined();
    expect(vx.keys.has(keyId(key))).toBe(false);
    // The excluded member can no longer be in a ring, nor rekey.
    const ring = [...currentRing(v), x.card.key].sort();
    c.add(
      createPoll(
        c.g,
        x,
        ring,
        { q: "?", options: ["x", "y"], multi: false, closes: 20 * HOUR },
        9 * HOUR,
      ),
    );
    for (const ev of createKeyEvents(c.g, x, randomBytes(32), [recipient(x)], 9 * HOUR)) c.add(ev);
    v = await c.view(a, 10 * HOUR);
    expect(v.polls.filter((p) => !p.poll.exclude)).toHaveLength(0);
    expect(v.writeKey).toEqual(key);
  });

  test("a key given to someone excluded is replaced, though not forever", async () => {
    const c = await club(4);
    const [a, b, d, x] = c.people as [Me, Me, Me, Me];
    const opts = { q: "?", options: ["yes", "no"], multi: false, closes: 5 * HOUR };
    const motion = createPoll(c.g, a, c.ring, { ...opts, exclude: x.card.key }, 2 * HOUR);
    const mid = c.add(motion);
    for (const p of [a, b, d]) c.add(createVote(c.g, p, motion, mid, [0], 0, 3 * HOUR));
    // d's device had not heard of the exclusion, and made a key for x too.
    const give = (key: Bytes, to: Me[], at: number) => {
      for (const ev of createKeyEvents(c.g, d, key, to.map(recipient), at)) c.add(ev);
      return key;
    };
    give(randomBytes(32), [a, b, d, x], 6 * HOUR);
    for (const p of [a, b, d])
      expect(await c.view(p, 7 * HOUR)).toMatchObject({ needsRekey: true, writable: false });
    const good = give(randomBytes(32), [a, b, d], 7 * HOUR);
    for (const p of [a, b, d]) {
      const v = await c.view(p, 8 * HOUR);
      expect(v).toMatchObject({ needsRekey: false, writable: true });
      expect(v.writeKey).toEqual(good);
    }
    // An app that takes x for a member would give it away each time: twice, then no more.
    give(good, [x], 9 * HOUR);
    expect((await c.view(a, 10 * HOUR)).needsRekey).toBe(true);
    give(randomBytes(32), [a, b, d, x], 10 * HOUR);
    expect(await c.view(a, 11 * HOUR)).toMatchObject({ needsRekey: false, writable: true });
  });

  test("a motion without a majority of the ring fails", async () => {
    const c = await club(4);
    const [a, b, , x] = c.people as [Me, Me, Me, Me];
    const motion = createPoll(
      c.g,
      a,
      c.ring,
      { q: "?", options: ["yes", "no"], multi: false, closes: 5 * HOUR, exclude: x.card.key },
      2 * HOUR,
    );
    const mid = c.add(motion);
    for (const p of [a, b]) c.add(createVote(c.g, p, motion, mid, [0], 0, 3 * HOUR));
    const v = await c.view(a, 6 * HOUR);
    expect(v.members).toHaveLength(4);
    expect(v.polls[0]?.passed).toBe(false);
  });

  test("newcomers after a rekey are listed for a grant", async () => {
    const c = await club(2);
    const [a] = c.people as [Me, Me];
    const key = randomBytes(32);
    const v0 = await c.view();
    for (const ev of createKeyEvents(c.g, a, key, v0.members, 2 * HOUR)) c.add(ev);
    const z = newMe("z");
    c.add(createAdmit(c.g, z, { vouches: [vouchFor(c.g, a, z.card)] }, 3 * HOUR));
    let v = await c.view(a, 4 * HOUR);
    expect(v.needsGrant.map((m) => m.key)).toEqual([z.card.key]);
    for (const ev of createKeyEvents(c.g, a, key, [recipient(z)], 4 * HOUR)) c.add(ev);
    v = await c.view(z, 5 * HOUR);
    expect(v.needsGrant).toEqual([]);
    expect(v.writeKey).toEqual(key);
  });
});

test("a rekey for a large group is split into key events every member can read", async () => {
  const c = await club(MAX_KEY_BOXES + 3);
  const [a] = c.people as Me[];
  const v0 = await c.view();
  const key = randomBytes(32);
  const events = createKeyEvents(c.g, a as Me, key, v0.members, 2 * HOUR);
  expect(events.map((e) => e.boxes.length)).toEqual([MAX_KEY_BOXES, 3]);
  // Each one stays in the 32 KiB padding bucket.
  for (const ev of events) expect(pad(utf8(JSON.stringify(ev))).length).toBeLessThanOrEqual(32768);
  for (const ev of events) c.add(ev);
  // Checked once, folded from every member's seat.
  const valid = await new Verifier(c.g.groupId).run(c.events);
  for (const p of c.people) {
    const v = fold(c.g, c.genesisId, c.events, valid, p, 3 * HOUR);
    expect(v.writeKey).toEqual(key);
    expect(v.needsGrant).toEqual([]);
  }
}, 30_000);

test("earlier keys go to whoever lacks them, in events of the usual size", async () => {
  const c = await club(14);
  const [a] = c.people as Me[];
  const members = (await c.view()).members;
  const old = Array.from({ length: MAX_PAST }, () => randomBytes(32));
  const key = randomBytes(32);
  const past = new Map(members.map((m) => [m.box, old]));
  const out = Array.from({ length: 256 }, () => toB64u(randomBytes(32)));
  const events = createKeyEvents(c.g, a as Me, key, members, 2 * HOUR, out, past);
  for (const ev of events) {
    expect(pad(utf8(JSON.stringify(ev))).length).toBeLessThanOrEqual(32768);
    expect(parseEvent(JSON.parse(JSON.stringify(ev)))).not.toBeNull();
    c.add(ev);
  }
  const valid = await new Verifier(c.g.groupId).run(c.events);
  for (const p of c.people) {
    const v = fold(c.g, c.genesisId, c.events, valid, p, 3 * HOUR);
    for (const k of [key, ...old]) expect(v.keys.get(keyId(k))).toEqual(k);
    expect(v.writeKey).toEqual(key);
    expect(v.needsPast.size).toBe(0);
  }
  // Someone who came in since is due the current key, and those before it.
  const z = newMe("z");
  c.add(createAdmit(c.g, z, { vouches: [vouchFor(c.g, a as Me, z.card)] }, 3 * HOUR));
  const v = await c.view(a, 4 * HOUR);
  expect(v.needsGrant.map((m) => m.key)).toEqual([z.card.key]);
  expect([...v.needsPast.keys()]).toEqual([z.card.key]);
  expect(v.needsPast.get(z.card.key)?.length).toBe(MAX_PAST);
}, 30_000);

test("a key box tampered with does not open, and the member is still due the key", async () => {
  const c = await club(2);
  const [a, b] = c.people as [Me, Me];
  const key = randomBytes(32);
  const [ev] = createKeyEvents(c.g, a, key, (await c.view()).members, 2 * HOUR);
  if (!ev) throw new Error("no key event");
  const mine = ev.boxes.find((x) => x.to === b.card.box);
  if (!mine) throw new Error("no box for b");
  const raw = Buffer.from(mine.box, "base64url");
  raw[raw.length - 1] = (raw[raw.length - 1] as number) ^ 1;
  mine.box = toB64u(raw);
  ev.sig = toB64u(schnorrSign(DOMAIN.key, a.sign.secret, signedMessage(c.g.groupId, ev)));
  c.add(ev);
  expect((await c.view(a, 3 * HOUR)).writeKey).toEqual(key);
  expect((await c.view(b, 3 * HOUR)).keys.has(keyId(key))).toBe(false);
});

test("forged ring signatures are rejected", async () => {
  const c = await club(3);
  const [a] = c.people as [Me, Me, Me];
  const poll = createPoll(
    c.g,
    a,
    c.ring,
    { q: "?", options: ["x", "y"], multi: false, closes: 5 * HOUR },
    2 * HOUR,
  );
  c.add({ ...poll, q: "edited" });
  expect((await c.view()).polls).toHaveLength(0);
});

describe("entry passwords", () => {
  test("a password admits once, anonymously; a second use and another organizer's do not", async () => {
    const org = newIssuer();
    const w = world({ vouches: 0, issuers: [toB64u(org.pub)] });
    const { event, passwords } = createPassBatch(w.g, org, 3, 1_500_000);
    const bid = w.add(event);
    expect(passwords).toHaveLength(3);
    for (const p of passwords)
      expect(p).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(normalizePassword(` ${passwords[0]?.toLowerCase().replaceAll("-", " ")} `)).toBe(
      passwords[0]?.replaceAll("-", "") as string,
    );
    const pw = (i: number) => normalizePassword(passwords[i] as string) as string;

    const ann = newMe("ann");
    w.add(
      createAdmit(
        w.g,
        ann,
        { vouches: [], pass: passProof(w.g, ann, event, bid, pw(1)) },
        2_000_000,
      ),
    );
    // The same password again, for someone else: refused.
    const bo = newMe("bo");
    w.add(
      createAdmit(w.g, bo, { vouches: [], pass: passProof(w.g, bo, event, bid, pw(1)) }, 2_100_000),
    );
    // Another password of the batch: fine.
    const cy = newMe("cy");
    w.add(
      createAdmit(w.g, cy, { vouches: [], pass: passProof(w.g, cy, event, bid, pw(2)) }, 2_200_000),
    );
    let v = await w.view();
    expect(v.members.map((m) => m.name)).toEqual(["ada", "ann", "cy"]);
    expect(v.members[1]?.via).toBe("ticket");
    expect(v.passBatches[0]?.used).toBe(2);

    // A batch signed by an organizer of no policy admits nobody.
    const rogue = newIssuer();
    const other = createPassBatch(w.g, rogue, 1, 2_300_000);
    const oid = w.add(other.event);
    const dee = newMe("dee");
    const p0 = normalizePassword(other.passwords[0] as string) as string;
    w.add(
      createAdmit(
        w.g,
        dee,
        { vouches: [], pass: passProof(w.g, dee, other.event, oid, p0) },
        2_400_000,
      ),
    );
    // Nor does a proof made for another newcomer's card.
    const eve = newMe("eve");
    const stolen = passProof(w.g, newMe("x"), event, bid, pw(0));
    w.add(createAdmit(w.g, eve, { vouches: [], pass: stolen }, 2_500_000));
    v = await w.view();
    expect(v.members.map((m) => m.name)).toEqual(["ada", "ann", "cy"]);
    expect(v.passBatches).toHaveLength(1);
  });
});

test("an admission with the most vouches a new group may ask for fits in an event", () => {
  const g = groupKeys(randomBytes(32));
  const me = newMe("zoe");
  const some = (n: number, bytes: number) =>
    Array.from({ length: n }, () => toB64u(randomBytes(bytes)));
  const size = (members: number, motions: number) => {
    const of = some(members, 32);
    const seen = some(motions, 32);
    // Everyone in a group one member short of the count vouches, and names everyone.
    const vouches = of.map((by) => ({ by, sig: toB64u(randomBytes(64)), seen, of }));
    return utf8(JSON.stringify(createAdmit(g, me, { vouches, seen }))).length;
  };
  expect(size(MAX_VOUCHES - 1, 16)).toBeLessThan(MAX_PLAINTEXT);
  expect(size(44, 0)).toBeGreaterThan(MAX_PLAINTEXT);
});
