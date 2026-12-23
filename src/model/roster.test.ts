/** The second membership rules: what a member who modifies the app can and cannot do. */
import { describe, expect, test } from "bun:test";
import { newIssuer } from "../crypto/blind";
import { groupKeys, keyId } from "../crypto/seal";
import { randomBytes, toB64u } from "../lib/bytes";
import {
  createAdmit,
  createAgree,
  createGenesis,
  createKeyEvents,
  createPassBatch,
  createPoll,
  createRules,
  createVote,
  createVouchEvent,
  type Known,
  type Me,
  newMe,
  normalizePassword,
  passProof,
  vouchFor,
} from "./author";
import { type AgoraEvent, eventId, type Policy, parseEvent } from "./events";
import { currentRing, fold, type GroupView } from "./group";
import { vouchQuorum } from "./roster";
import { Verifier } from "./verify";

const HOUR = 3_600_000;
const names = (v: GroupView) => v.members.map((m) => m.name).sort();

class Club {
  readonly g = groupKeys(randomBytes(32));
  readonly events = new Map<string, AgoraEvent>();
  readonly people = new Map<string, Me>();
  readonly verifier = new Verifier(this.g.groupId);
  readonly genesisId: string;
  /** For a group made under the first rules: the move everyone follows. */
  followed: string | undefined;
  constructor(
    readonly policy: Policy = { vouches: 2, issuers: [] },
    rules: 1 | 2 = 2,
  ) {
    const ada = newMe("ada");
    this.people.set("ada", ada);
    this.genesisId = this.add(
      createGenesis(this.g, ada, { name: "Club", about: "", policy, rules }, HOUR),
    );
  }
  me(name: string): Me {
    let m = this.people.get(name);
    if (!m) {
      m = newMe(name);
      this.people.set(name, m);
    }
    return m;
  }
  key = (name: string) => this.me(name).card.key;
  keys = (...list: string[]) => list.map(this.key).sort();
  add(ev: AgoraEvent): string {
    // As it would come from the network.
    const parsed = parseEvent(JSON.parse(JSON.stringify(ev)));
    if (!parsed) throw new Error(`does not parse: ${ev.t}`);
    const id = eventId(parsed);
    this.events.set(id, parsed);
    return id;
  }
  async view(now = 100 * HOUR, who = "ada", events = this.events, follow = this.followed) {
    const valid = await this.verifier.run(events);
    return fold(this.g, this.genesisId, events, valid, this.me(who), now, new Map(), follow);
  }
  /** What an honest member's vouch says. */
  async known(now?: number): Promise<Known> {
    const v = await this.view(now);
    if (v.rules === 1) return {};
    const small = v.members.length < vouchQuorum(this.policy);
    return { seen: v.motions, ...(small ? { of: currentRing(v) } : {}) };
  }
  /** Lets someone in the way the app does. */
  async join(name: string, by: string[], at: number, known?: Known): Promise<string> {
    const k = known ?? (await this.known(at));
    const card = this.me(name).card;
    return this.add(
      createAdmit(
        this.g,
        this.me(name),
        {
          vouches: by.map((b) => vouchFor(this.g, this.me(b), card, k)),
          ...(k.seen ? { seen: k.seen } : {}),
        },
        at,
      ),
    );
  }
  /** A key as the app makes it: it says who its author knows to be out. */
  async rekey(
    by: string,
    key: Uint8Array,
    to: readonly { box: string; boxKey: string }[],
    at: number,
  ): Promise<void> {
    const out = (await this.view(at, by)).excluded.map((m) => m.key);
    for (const ev of createKeyEvents(this.g, this.me(by), key, to, at, out)) this.add(ev);
  }
  motion(
    author: string,
    target: string,
    ring: string[],
    o: { at: number; closes: number; yes: string[]; no?: string[]; seen?: string[] | undefined },
  ): string {
    const ev = createPoll(
      this.g,
      this.me(author),
      this.keys(...ring),
      {
        q: "?",
        options: ["yes", "no"],
        multi: false,
        closes: o.closes,
        exclude: this.key(target),
        seen: o.seen ?? [],
      },
      o.at,
    );
    const id = this.add(ev);
    for (const n of o.yes)
      this.add(createVote(this.g, this.me(n), ev, id, [0], 0, Math.min(o.at + 1, o.closes)));
    for (const n of o.no ?? [])
      this.add(createVote(this.g, this.me(n), ev, id, [1], 0, Math.min(o.at + 1, o.closes)));
    return id;
  }
}

/** ada, bob, then the others, each let in by two members. */
async function club(rest: string[], policy?: Policy): Promise<Club> {
  const c = new Club(policy);
  await c.join("bob", ["ada"], 2 * HOUR);
  let i = 0;
  for (const n of rest) await c.join(n, ["ada", "bob"], 2 * HOUR + ++i);
  expect(names(await c.view(3 * HOUR))).toEqual(["ada", "bob", ...rest].sort());
  return c;
}

/** The view must be the same whatever order the events came in, and however often it is folded. */
async function sameInEveryOrder(c: Club, now = 100 * HOUR, rounds = 40): Promise<GroupView> {
  const shape = (v: GroupView) =>
    JSON.stringify([
      v.members.map((m) => [m.key, m.vouchedBy, m.via]).sort(),
      v.excluded.map((m) => [m.key, m.excludedAt]).sort(),
      v.polls.map((p) => [p.id, p.passed, p.needed, p.omitted]),
      v.lateMembers.map((m) => m.key).sort(),
      v.motions,
      v.needsRekey,
    ]);
  const want = await c.view(now);
  let all = [...c.events];
  for (let i = 0; i < rounds; i++) {
    // Fisher-Yates on a generator with a fixed seed: a failure can be run again.
    let seed = 0x9e3779b9 ^ (i * 2654435761);
    const next = (n: number) => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0;
      return (seed >>> 0) % n;
    };
    all = [...all];
    for (let k = all.length - 1; k > 0; k--) {
      const j = next(k + 1);
      [all[k], all[j]] = [all[j] as (typeof all)[number], all[k] as (typeof all)[number]];
    }
    // Folded on the way too: what was seen before must not change the end.
    await c.view(now, "ada", new Map(all.slice(0, Math.floor(all.length / 2))));
    expect(shape(await c.view(now, "ada", new Map(all)))).toBe(shape(want));
  }
  return want;
}

describe("motions to exclude", () => {
  test("one member's motion, over a ring of their own, expels nobody", async () => {
    const c = await club(["carol", "dan", "mallory"]);
    const id = c.motion("mallory", "ada", ["mallory"], {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["mallory"],
    });
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol", "dan", "mallory"]);
    const pv = v.polls.find((p) => p.id === id);
    expect(pv).toMatchObject({ passed: false, needed: 3, omitted: 4 });
    expect(v.needsRekey).toBe(false);
  });

  test("a minority fails, whoever the target and whatever the ring leaves out", async () => {
    for (const target of ["ada", "bob", "carol"]) {
      const c = await club(["carol", "dan", "eve", "k1", "k2"]);
      c.motion("k1", target, ["k1", "k2", target], {
        at: 3 * HOUR,
        closes: 4 * HOUR,
        yes: ["k1", "k2"],
      });
      expect(names(await c.view())).toHaveLength(7);
    }
  });

  test("a majority of the members passes, even over a ring that leaves some out", async () => {
    const c = await club(["carol", "dan", "eve"]);
    c.motion("bob", "eve", ["ada", "bob", "carol", "eve"], {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["ada", "bob", "carol"],
    });
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol", "dan"]);
    expect(v.needsRekey).toBe(true);
  });

  test("dated when the group was small, it still needs a majority of today's members", async () => {
    const c = await club(["k1", "k2", "dan", "eve", "fred"]);
    // Two early members, once a majority with bob gone, pretend to have voted back then.
    c.motion("k1", "bob", ["bob", "k1", "ada"], {
      at: 2 * HOUR + 2,
      closes: 2 * HOUR + 3,
      yes: ["k1", "ada"],
    });
    expect(names(await c.view())).toHaveLength(7);
  });

  test("groups of one and two: nobody can be expelled by one person", async () => {
    const one = new Club();
    one.motion("ada", "ada", ["ada"], { at: 2 * HOUR, closes: 3 * HOUR, yes: [] });
    expect(names(await one.view())).toEqual(["ada"]);
    const two = await club([]);
    two.motion("bob", "ada", ["ada", "bob"], { at: 3 * HOUR, closes: 4 * HOUR, yes: ["bob"] });
    two.motion("bob", "ada", ["bob"], { at: 3 * HOUR, closes: 4 * HOUR, yes: ["bob"] });
    expect(names(await sameInEveryOrder(two))).toEqual(["ada", "bob"]);
  });

  test("a ring with a stranger in it never passes", async () => {
    const c = await club(["carol"]);
    c.motion("bob", "ada", ["ada", "bob", "carol", "ghost"], {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["bob", "carol", "ghost"],
    });
    expect(names(await c.view())).toEqual(["ada", "bob", "carol"]);
  });

  test("members already out no longer count, once the motion knows it", async () => {
    const c = await club(["carol", "dan", "eve", "x1", "x2"]);
    const all = ["ada", "bob", "carol", "dan", "eve", "x1", "x2"];
    const first = c.motion("ada", "x1", all, {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["ada", "bob", "carol", "dan"],
    });
    const six = all.filter((n) => n !== "x1");
    const second = c.motion("ada", "x2", six, {
      at: 5 * HOUR,
      closes: 6 * HOUR,
      yes: ["ada", "bob", "carol", "dan"],
      seen: [first],
    });
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol", "dan", "eve"]);
    expect(v.polls.find((p) => p.id === second)?.needed).toBe(4);
  });

  test("someone excluded is still named as such once their voucher is excluded too", async () => {
    const c = await club(["carol", "dan", "eve"]);
    const all = ["ada", "bob", "carol", "dan", "eve"];
    const first = c.motion("bob", "carol", all, {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["ada", "bob", "dan"],
    });
    c.motion("bob", "ada", ["ada", "bob", "dan", "eve"], {
      at: 5 * HOUR,
      closes: 6 * HOUR,
      yes: ["bob", "dan", "eve"],
      seen: [first],
    });
    // Eve heard of the last one only: her key goes to carol too.
    const { members } = await c.view(3 * HOUR);
    const to = members.filter((m) => m.name !== "ada");
    for (const ev of createKeyEvents(
      c.g,
      c.me("eve"),
      randomBytes(32),
      to,
      7 * HOUR,
      c.keys("ada"),
    ))
      c.add(ev);
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["bob", "dan", "eve"]);
    expect(v.excluded.map((m) => m.name).sort()).toEqual(["ada", "carol"]);
    // It is not one to write with.
    expect(v.needsRekey).toBe(true);
  });

  test("whoever an excluded member let in stays once that member's own voucher is excluded", async () => {
    const c = await club(["carol"]);
    // Bob and carol let dan in, bob and dan let eve in. Ada stood behind carol.
    await c.join("dan", ["bob", "carol"], 2 * HOUR + 10);
    await c.join("eve", ["bob", "dan"], 2 * HOUR + 11);
    await c.join("fred", ["bob", "eve"], 2 * HOUR + 12);
    const first = c.motion("bob", "carol", ["ada", "bob", "carol", "dan", "eve", "fred"], {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["ada", "bob", "dan", "eve"],
    });
    c.motion("bob", "ada", ["ada", "bob", "dan", "eve", "fred"], {
      at: 5 * HOUR,
      closes: 6 * HOUR,
      yes: ["bob", "dan", "eve"],
      seen: [first],
    });
    // Carol cannot let anyone else in, whatever the date.
    await c.join("friend", ["bob", "carol"], 2 * HOUR + 13);
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["bob", "dan", "eve", "fred"]);
    expect(v.excluded.map((m) => m.name).sort()).toEqual(["ada", "carol"]);
  });

  test("two motions at once: both can pass, one against each other's author too", async () => {
    const c = await club(["carol", "dan", "eve"]);
    const all = ["ada", "bob", "carol", "dan", "eve"];
    // Each target still votes in the other motion: it was open before they were out.
    c.motion("dan", "eve", all, { at: 3 * HOUR, closes: 5 * HOUR, yes: ["ada", "bob", "dan"] });
    c.motion("eve", "dan", all, { at: 3 * HOUR, closes: 4 * HOUR, yes: ["ada", "carol", "eve"] });
    expect(names(await sameInEveryOrder(c))).toEqual(["ada", "bob", "carol"]);
  });
});

/** ada founded the group and was expelled by bob and carol. */
async function withoutAda(rest: string[] = []): Promise<Club & { motionId: string }> {
  const c = await club(["carol", ...rest]);
  const motionId = c.motion("bob", "ada", ["ada", "bob", "carol", ...rest], {
    at: 4 * HOUR,
    closes: 5 * HOUR,
    yes: ["bob", "carol", ...rest],
  });
  expect(names(await c.view(6 * HOUR))).toEqual(["bob", "carol", ...rest].sort());
  return Object.assign(c, { motionId });
}

describe("an expelled member", () => {
  test("cannot come back under a new key with a vouch from before", async () => {
    const c = await withoutAda();
    // As if ada had let someone in when she was still alone.
    await c.join("newcomer", ["ada"], HOUR + 1, { seen: [], of: c.keys("ada") });
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["bob", "carol"]);
    expect(v.excluded.map((m) => m.name)).toEqual(["ada"]);
  });

  test("cannot undo the exclusion by inventing members, however many and however tied", async () => {
    const c = await withoutAda();
    const fakes = ["f0", "f1", "f2", "f3", "f4", "f5"];
    await c.join("f0", ["ada"], HOUR + 1, { seen: [], of: c.keys("ada") });
    for (let i = 1; i < fakes.length; i++)
      await c.join(fakes[i] as string, ["ada", fakes[i - 1] as string], HOUR + 1 + i, { seen: [] });
    // They vouch for each other, and for the real members.
    for (const a of fakes)
      for (const b of [...fakes, "bob", "carol"])
        if (a !== b) c.add(createVouchEvent(c.g, c.me(a), c.me(b).card, HOUR + 2, { seen: [] }));
    const v = await sameInEveryOrder(c, 100 * HOUR, 10);
    expect(names(v)).toEqual(["bob", "carol"]);
    expect(v.polls[0]).toMatchObject({ passed: true, omitted: 0 });
  });

  test("cannot use what devices vouch for by themselves while the motion is open", async () => {
    const c = await club(["carol", "dan"]);
    const id = c.motion("bob", "ada", ["ada", "bob", "carol", "dan"], {
      at: 4 * HOUR,
      closes: 6 * HOUR,
      yes: ["bob", "carol", "dan"],
    });
    // Let in by ada alone, as if from the start: honest devices witness them, and say when.
    for (let i = 0; i < 5; i++) {
      const name = `f${i}`;
      await c.join(name, ["ada"], HOUR + 1 + i, { seen: [], of: c.keys("ada") });
      const known: Known = { seen: [id], auto: true };
      c.add(createVouchEvent(c.g, c.me("carol"), c.me(name).card, 5 * HOUR, known));
    }
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["bob", "carol", "dan"]);
    expect(v.polls[0]).toMatchObject({ passed: true, needed: 3 });
  });

  test("an invented crowd cannot expel the others with a motion from before either", async () => {
    const c = await withoutAda(["dan"]);
    await c.join("f0", ["ada"], HOUR + 1, { seen: [], of: c.keys("ada") });
    for (let i = 1; i < 6; i++)
      await c.join(`f${i}`, ["ada", `f${i - 1}`], HOUR + 1 + i, { seen: [] });
    const crowd = ["f0", "f1", "f2", "f3", "f4", "f5"];
    c.motion("ada", "bob", ["ada", "bob", ...crowd], {
      at: HOUR + 10,
      closes: HOUR + 11,
      yes: ["ada", ...crowd],
    });
    expect(names(await sameInEveryOrder(c))).toEqual(["bob", "carol", "dan"]);
  });

  test("cannot vouch while the motion was open for someone it did not know", async () => {
    const c = await club(["carol", "dan"]);
    c.motion("bob", "dan", ["ada", "bob", "carol", "dan"], {
      at: 4 * HOUR,
      closes: 6 * HOUR,
      yes: ["ada", "bob", "carol"],
    });
    await c.join("friend", ["dan", "carol"], 5 * HOUR, { seen: [] });
    expect(names(await c.view(5.5 * HOUR))).toContain("friend");
    expect(names(await sameInEveryOrder(c))).toEqual(["ada", "bob", "carol"]);
    // Another member's word is enough to get them back in.
    await c.join("friend", ["carol", "bob"], 7 * HOUR);
    expect(names(await c.view())).toEqual(["ada", "bob", "carol", "friend"]);
  });

  test("cannot be kept in by vouches the founder gave while alone, never used until now", async () => {
    const c = await club(["carol", "mallory"]);
    c.motion("bob", "mallory", ["ada", "bob", "carol", "mallory"], {
      at: 4 * HOUR,
      closes: 5 * HOUR,
      yes: ["ada", "bob", "carol"],
    });
    // Mallory holds the keys ada vouched for back then, one after the other.
    for (let i = 0; i < 4; i++)
      await c.join(`f${i}`, ["ada"], HOUR + 1 + i, { seen: [], of: c.keys("ada") });
    const v = await sameInEveryOrder(c);
    expect(v.excluded.map((m) => m.name)).toEqual(["mallory"]);
    // They do hold ada's word: members, but without the key until someone says so.
    expect(v.lateMembers.map((m) => m.name).sort()).toEqual(["f0", "f1", "f2", "f3"]);
  });

  test("cannot leave a friend behind on the word of devices alone", async () => {
    const c = await club(["carol", "dan"], { vouches: 1, issuers: [] });
    const id = c.motion("bob", "dan", ["ada", "bob", "carol", "dan"], {
      at: 4 * HOUR,
      closes: 6 * HOUR,
      yes: ["ada", "bob", "carol"],
    });
    const card = c.me("friend").card;
    const by = (n: string, auto?: true) =>
      vouchFor(c.g, c.me(n), card, { seen: [id], ...(auto ? { auto } : {}) });
    const enter = (at: number, ...vouches: ReturnType<typeof by>[]) =>
      c.add(createAdmit(c.g, c.me("friend"), { vouches, seen: [id] }, at));
    enter(5 * HOUR, by("dan"), by("ada", true), by("bob", true));
    expect(names(await c.view(5.5 * HOUR))).toContain("friend");
    expect(names(await sameInEveryOrder(c))).not.toContain("friend");
    // Someone's own word does it, witnessed by a device.
    enter(7 * HOUR, by("carol"), by("ada", true));
    expect(names(await c.view())).toContain("friend");
  });

  test("cannot take a spent entry password over for a new key", async () => {
    const org = newIssuer();
    const c = new Club({ vouches: 0, issuers: [toB64u(org.pub)] });
    const { event, passwords } = createPassBatch(c.g, org, 4, 1.5 * HOUR);
    const batch = c.add(event);
    const enter = (name: string, i: number, at: number) =>
      c.add(
        createAdmit(
          c.g,
          c.me(name),
          {
            vouches: [],
            pass: passProof(
              c.g,
              c.me(name),
              event,
              batch,
              normalizePassword(passwords[i] as string) as string,
            ),
            seen: [],
          },
          at,
        ),
      );
    ["bob", "carol", "xavier"].forEach((n, i) => {
      enter(n, i, 2 * HOUR + i);
    });
    c.motion("bob", "xavier", ["ada", "bob", "carol", "xavier"], {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["ada", "bob", "carol"],
    });
    enter("again", 2, 1.6 * HOUR);
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol"]);
    expect(v.passBatches[0]?.used).toBe(3);
  });

  test("a key they make, whatever its date, is never the one the group writes with", async () => {
    const c = await withoutAda();
    const key = randomBytes(32);
    const to = (n: string) => ({ box: c.me(n).card.box, boxKey: c.me(n).boxKey });
    await c.rekey("bob", key, ["bob", "carol"].map(to), 6 * HOUR);
    for (const at of [4.9 * HOUR, 7 * HOUR])
      for (const ev of createKeyEvents(
        c.g,
        c.me("ada"),
        randomBytes(32),
        ["ada", "bob", "carol"].map(to),
        at,
        [c.key("ada")],
      ))
        c.add(ev);
    expect((await c.view(8 * HOUR, "bob")).writeKey).toEqual(key);
  });
});

describe("one attacker with every freedom but other people's keys", () => {
  const roll = (n: number) => (randomBytes(2)[0] as number) % n;
  const pick = <T>(l: readonly T[]): T => l[roll(l.length)] as T;
  const some = <T>(l: readonly T[], keep = 2): T[] => l.filter(() => roll(3) < keep);
  const HONEST = ["carol", "dan", "eve"];

  /** Random events only `who` and the people they invent can sign, dated anywhen. */
  async function mischief(c: Club, who: string, real: string[], motions: string[]) {
    const crowd: string[] = [];
    const mine = [who];
    const made = [...motions];
    // The founder, once out, is not drawn as the target of a motion of her own: that one can still
    // put out members who needed her vouch. A known limit, in SECURITY.md.
    const targets = who === "ada" && motions.length ? real : [...real, who];
    // Vouches honest members gave can be read by all, and used by whoever they name only.
    for (let i = 0; i < 14; i++) {
      const at = HOUR + roll(200) * (HOUR / 20);
      const known = (): Known => {
        const seen = some(made, 1).sort();
        const lists = [[who], ["ada"], [who, "bob"], mine, [...real, who]];
        return roll(2) ? { seen, of: c.keys(...new Set(pick(lists))) } : { seen };
      };
      const kind = roll(4);
      if (kind < 2) {
        const name = kind === 0 || !crowd.length ? `s${who}${i}` : pick(crowd);
        if (!crowd.includes(name)) crowd.push(name);
        const k = known();
        await c.join(name, [...new Set([who, ...some(mine)])], at, k);
        if (!mine.includes(name)) mine.push(name);
      } else if (kind === 2) {
        const ring = [...new Set([who, ...some([...real, ...mine])])];
        const yes = mine.filter((m) => ring.includes(m));
        const o = { at, closes: at + roll(3) * HOUR, yes, seen: some(made, 1) };
        made.push(c.motion(who, pick(targets), ring, o));
      } else
        c.add(
          createVouchEvent(c.g, c.me(pick(mine)), c.me(pick([...real, ...mine])).card, at, known()),
        );
    }
    return crowd;
  }

  test("inside the group: expels nobody and lets nobody in", async () => {
    for (let run = 0; run < 40; run++) {
      const c = await club(HONEST);
      const who = pick(["bob", "carol", "eve"]);
      const all = ["ada", "bob", ...HONEST];
      await mischief(
        c,
        who,
        all.filter((n) => n !== who),
        [],
      );
      expect(names(await c.view())).toEqual([...all].sort());
    }
  }, 60_000);

  test("expelled, the founder included: stays out, alone, and the others stay in", async () => {
    for (let run = 0; run < 60; run++) {
      const c = await club(HONEST);
      const all = ["ada", "bob", ...HONEST];
      const who = run % 2 ? "ada" : pick(["bob", "carol", "eve"]);
      const rest = all.filter((n) => n !== who);
      const id = c.motion(rest[0] as string, who, all, {
        at: 4 * HOUR,
        closes: 5 * HOUR,
        yes: rest.slice(0, 3),
        no: rest.slice(3),
      });
      await mischief(c, who, rest, [id]);
      const v = await c.view();
      expect(names(v)).toEqual([...rest].sort());
      expect(v.excluded.map((m) => m.name)).toEqual([who]);
    }
  }, 60_000);
});

describe("partitions, clocks and late arrivals", () => {
  test("someone let in on the other side of a partition stays, without the key by itself", async () => {
    const c = await club(["carol", "dan", "eve", "x"]);
    const all = ["ada", "bob", "carol", "dan", "eve", "x"];
    // On one side dan and eve let zoe in; on the other, x is excluded without knowing her.
    await c.join("zoe", ["dan", "eve"], 4 * HOUR, { seen: [] });
    c.motion("ada", "x", all, {
      at: 4 * HOUR,
      closes: 5 * HOUR,
      yes: ["ada", "bob", "carol", "dan"],
    });
    const key = randomBytes(32);
    const v0 = await c.view(6 * HOUR);
    // Nor does the new key go to her on its own.
    expect(v0.needsRekey).toBe(true);
    expect(v0.lateMembers.map((m) => m.name)).toEqual(["zoe"]);
    const five = v0.members.filter((m) => m.name !== "zoe");
    await c.rekey("ada", key, five, 6 * HOUR);
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol", "dan", "eve", "zoe"]);
    expect(v.needsGrant).toEqual([]);
    expect(v.lateMembers.map((m) => m.name)).toEqual(["zoe"]);
    // Zoe cannot have the group write with a key of hers in the meantime.
    const hers = randomBytes(32);
    await c.rekey("zoe", hers, v.members, 7 * HOUR);
    expect((await c.view(8 * HOUR, "bob")).writeKey).toEqual(key);
    // Someone says yes: she gets the key.
    await c.rekey("eve", key, v.lateMembers, 9 * HOUR);
    const after = await c.view(10 * HOUR, "zoe");
    expect(after.lateMembers).toEqual([]);
    expect(after.keys.has(keyId(key))).toBe(true);
    // Known to the next exclusion, she is one of the others from then on.
    const first = v.motions;
    c.motion("ada", "eve", ["ada", "bob", "carol", "dan", "eve", "zoe"], {
      at: 11 * HOUR,
      closes: 12 * HOUR,
      yes: ["ada", "bob", "carol", "zoe"],
      seen: first,
    });
    const next = await sameInEveryOrder(c, 100 * HOUR, 10);
    expect(names(next)).toEqual(["ada", "bob", "carol", "dan", "zoe"]);
    expect(next.lateMembers).toEqual([]);
  });

  test("someone let in after an exclusion, knowing it, gets the key by itself", async () => {
    const c = await withoutAda();
    await c.rekey("bob", randomBytes(32), (await c.view(6 * HOUR)).members, 6 * HOUR);
    await c.join("dan", ["bob", "carol"], 7 * HOUR);
    const v = await c.view(8 * HOUR, "bob");
    expect(names(v)).toEqual(["bob", "carol", "dan"]);
    expect(v.needsGrant.map((m) => m.name)).toEqual(["dan"]);
    expect(v.lateMembers).toEqual([]);
  });

  test("clocks a day apart change nothing", async () => {
    const c = await club(["carol", "dan"]);
    const day = 24 * HOUR;
    // The motion's author is a day behind, the newcomer a day ahead: `seen` tells the order.
    const id = c.motion("bob", "dan", ["ada", "bob", "carol", "dan"], {
      at: 30 * HOUR - day,
      closes: 31 * HOUR,
      yes: ["ada", "bob", "carol"],
    });
    await c.join("eve", ["ada", "bob"], 32 * HOUR + day, { seen: [id] });
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol", "eve"]);
    expect(v.polls[0]?.needed).toBe(3);
    expect(v.lateMembers).toEqual([]);
  });

  test("a key made without knowing of an exclusion is replaced once it is known", async () => {
    const c = await club(["carol", "dan", "x", "y"]);
    const all = ["ada", "bob", "carol", "dan", "x", "y"];
    c.motion("ada", "y", all, {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["ada", "bob", "carol", "x"],
    });
    // Rekeyed for y's exclusion on a device that has not heard of the motion against x.
    const five = (await c.view(5 * HOUR)).members;
    await c.rekey("dan", randomBytes(32), five, 6 * HOUR);
    expect((await c.view(7 * HOUR)).needsRekey).toBe(false);
    c.motion("ada", "x", all, {
      at: 3 * HOUR,
      closes: 4.5 * HOUR,
      yes: ["ada", "bob", "carol", "dan"],
    });
    const v = await sameInEveryOrder(c, 7 * HOUR, 10);
    expect(names(v)).toEqual(["ada", "bob", "carol", "dan"]);
    expect(v.needsRekey).toBe(true);
  });

  test("random histories, honest and not: every order gives the same roster", async () => {
    for (let run = 0; run < 6; run++) {
      const c = await club(["p2", "p3", "p4"]);
      const all = ["ada", "bob", "p2", "p3", "p4"];
      const pick = (l: string[]) => l[(randomBytes(1)[0] as number) % l.length] as string;
      const some = (l: string[]) => l.filter(() => (randomBytes(1)[0] as number) % 3 > 0);
      const made: string[] = [];
      for (let i = 0; i < 10; i++) {
        const at = (2 + ((randomBytes(1)[0] as number) % 40)) * HOUR;
        if (i % 2) {
          const who = `r${run}-${i}`;
          const of = i % 5 === 0 ? { of: c.keys("ada") } : {};
          await c.join(who, [...new Set([pick(all), pick(all), "ada"])], at, {
            seen: some(made).sort(),
            ...of,
          });
          all.push(who);
        } else {
          const ring = [...new Set([pick(all), ...some(all)])];
          const yes = some(ring);
          const author = ring[0] as string;
          made.push(
            c.motion(author, pick(all), ring, { at, closes: at + HOUR, yes, seen: some(made) }),
          );
        }
      }
      await sameInEveryOrder(c, 100 * HOUR, 12);
    }
  }, 60_000);
});

describe("which rules", () => {
  /** A group made under the first rules, moved to the second by its founder. */
  async function moved() {
    const c = new Club({ vouches: 1, issuers: [] }, 1);
    for (const n of ["bob", "carol", "dan", "x"]) await c.join(n, ["ada"], 2 * HOUR, {});
    // Four of five excluded x under the first rules.
    const old = createPoll(
      c.g,
      c.me("bob"),
      c.keys("ada", "bob", "carol", "x"),
      { q: "?", options: ["yes", "no"], multi: false, closes: 4 * HOUR, exclude: c.key("x") },
      3 * HOUR,
    );
    const oldId = c.add(old);
    for (const n of ["ada", "bob", "carol"])
      c.add(createVote(c.g, c.me(n), old, oldId, [0], 0, 3 * HOUR + 1));
    const poll = createPoll(
      c.g,
      c.me("bob"),
      c.keys("ada", "bob", "x"),
      { q: "Lunch?", options: ["a", "b"], multi: false, closes: 3.5 * HOUR },
      3 * HOUR,
    );
    const pollId = c.add(poll);
    c.add(createVote(c.g, c.me("x"), poll, pollId, [1], 0, 3 * HOUR + 1));
    const before = await c.view(9 * HOUR);
    const rules = createRules(
      c.g,
      c.me("ada"),
      currentRing(before),
      before.excluded.map((m) => ({ key: m.key, at: m.excludedAt as number })),
      10 * HOUR,
    );
    const rulesId = c.add(rules);
    for (const n of ["bob", "carol", "dan"]) c.add(createAgree(c.g, c.me(n), rulesId, 10 * HOUR));
    c.followed = rulesId;
    return { c, before, pollId, oldId, rulesId };
  }

  test("an older group reads as before until its founder moves it, and nothing is lost", async () => {
    const { c, before, pollId, oldId, rulesId } = await moved();
    expect(before.rules).toBe(1);
    expect(names(before)).toEqual(["ada", "bob", "carol", "dan"]);
    const v = await sameInEveryOrder(c);
    expect(v).toMatchObject({ rules: 2, rulesId });
    expect(names(v)).toEqual(names(before));
    expect(v.members.map((m) => m.boxKey).sort()).toEqual(
      before.members.map((m) => m.boxKey).sort(),
    );
    expect(v.excluded.map((m) => [m.name, m.excludedAt])).toEqual([["x", 4 * HOUR]]);
    // Its polls, votes and results are all there, the motion that passed included.
    expect(v.polls.map((p) => [p.id, p.counts, p.passed]).sort()).toEqual(
      before.polls.map((p) => [p.id, p.counts, p.passed]).sort(),
    );
    expect(v.polls.find((p) => p.id === pollId)?.counts).toEqual([0, 1]);
    expect(v.polls.find((p) => p.id === oldId)?.passed).toBe(true);
  });

  test("the first rules cannot be claimed back after that", async () => {
    const { c } = await moved();
    // A motion as the first rules had them, dated before the move, over a ring of one.
    const ev = createPoll(
      c.g,
      c.me("dan"),
      c.keys("dan"),
      { q: "?", options: ["yes", "no"], multi: false, closes: 3 * HOUR, exclude: c.key("ada") },
      2.5 * HOUR,
    );
    const id = c.add(ev);
    c.add(createVote(c.g, c.me("dan"), ev, id, [0], 0, 2.6 * HOUR));
    // The excluded member lets a friend in, dated from the start.
    await c.join("friend", ["x"], 2 * HOUR + 1, {});
    // One member's word was enough then; two are needed now, old vouches included.
    await c.join("alone", ["dan"], 2 * HOUR + 1, {});
    await c.join("two", ["dan", "carol"], 2 * HOUR + 1, {});
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol", "dan", "two"]);
  });

  test("in a group made with the second rules, vouches of the first count for nothing", async () => {
    const c = await club(["carol"]);
    await c.join("old", ["ada", "bob"], 3 * HOUR, {});
    expect(names(await c.view())).toEqual(["ada", "bob", "carol"]);
    // Nor can `seen` be cut off a vouch to pass it for an old one, or changed.
    const v = vouchFor(c.g, c.me("ada"), c.me("dan").card, { seen: [], of: c.keys("ada") });
    for (const bad of [
      { by: v.by, sig: v.sig },
      { ...v, of: c.keys("ada", "bob") },
      { ...v, seen: ["0".repeat(32)] },
      { by: v.by, sig: v.sig, seen: [] },
    ])
      c.add(createAdmit(c.g, c.me("dan"), { vouches: [bad], seen: [] }, 2 * HOUR + 5));
    expect(names(await c.view())).toEqual(["ada", "bob", "carol"]);
  });
});

describe("dates that would give a right", () => {
  test("someone excluded since cannot take back an old yes to bring another one back", async () => {
    const c = await club(["carol", "dan", "eve"]);
    const all = ["ada", "bob", "carol", "dan", "eve"];
    const first = c.motion("ada", "eve", all, {
      at: 3 * HOUR,
      closes: 4 * HOUR,
      yes: ["ada", "bob", "dan"],
    });
    c.motion("ada", "dan", ["ada", "bob", "carol", "dan"], {
      at: 5 * HOUR,
      closes: 6 * HOUR,
      yes: ["ada", "bob", "carol"],
      seen: [first],
    });
    expect(names(await c.view())).toEqual(["ada", "bob", "carol"]);
    // Dan's yes was needed. He dates a change of mind before the closing.
    const poll = c.events.get(first) as Parameters<typeof createVote>[2];
    c.add(createVote(c.g, c.me("dan"), poll, first, [1], 7, 3.5 * HOUR));
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol"]);
    expect(v.polls.find((p) => p.id === first)).toMatchObject({ counts: [3, 0], yesStays: true });
  });

  test("a spent entry password does not go to whoever dates their entry before", async () => {
    const org = newIssuer();
    const c = new Club({ vouches: 0, issuers: [toB64u(org.pub)] });
    const { event, passwords } = createPassBatch(c.g, org, 6, 1.5 * HOUR);
    const batch = c.add(event);
    const enter = (name: string, i: number, at: number) => {
      const pw = normalizePassword(passwords[i] as string) as string;
      const pass = passProof(c.g, c.me(name), event, batch, pw);
      c.add(createAdmit(c.g, c.me(name), { vouches: [], pass, seen: [] }, at));
    };
    ["bob", "carol", "dan", "mallory"].forEach((n, i) => {
      enter(n, i, 2 * HOUR + i);
    });
    expect((await c.view()).members.filter((m) => m.unwitnessed)).toHaveLength(4);
    const witness = (by: string, who: string) =>
      c.add(createVouchEvent(c.g, c.me(by), c.me(who).card, 3 * HOUR, { seen: [], auto: true }));
    for (const n of ["bob", "carol", "dan", "mallory"])
      for (const by of ["ada", "bob", "carol"].filter((x) => x !== n).slice(0, 2)) witness(by, n);
    expect((await c.view()).members.filter((m) => m.unwitnessed)).toEqual([]);
    // Mallory learns bob's password later, and has only herself to say her other key came first.
    enter("fake", 0, 1.6 * HOUR);
    witness("mallory", "fake");
    witness("fake", "mallory");
    const v = await sameInEveryOrder(c);
    expect(names(v)).toEqual(["ada", "bob", "carol", "dan", "mallory"]);
  });

  test("a key does not pass for one made after an exclusion because it says so", async () => {
    const c = await club(["carol", "dan", "x"]);
    const all = ["ada", "bob", "carol", "dan", "x"];
    const to = (list: string[]) =>
      list.map((n) => ({ box: c.me(n).card.box, boxKey: c.me(n).boxKey }));
    c.motion("ada", "x", all, { at: 3 * HOUR, closes: 4 * HOUR, yes: ["ada", "bob", "carol"] });
    // Dated long after, on a device that had not heard of the exclusion.
    for (const ev of createKeyEvents(c.g, c.me("dan"), randomBytes(32), to(all), 50 * HOUR, []))
      c.add(ev);
    expect(await c.view()).toMatchObject({ needsRekey: true, writable: false });
    // And one made knowing it is good, whatever the clock of its author says.
    const key = randomBytes(32);
    for (const ev of createKeyEvents(c.g, c.me("bob"), key, to(all.slice(0, 4)), HOUR, c.keys("x")))
      c.add(ev);
    const v = await sameInEveryOrder(c, 100 * HOUR, 10);
    expect(v).toMatchObject({ needsRekey: false, writable: true, writeKey: key });
    // The excluded member says the key was given to them: they are not one to say so.
    for (const ev of createKeyEvents(c.g, c.me("x"), key, to(["x"]), 3.5 * HOUR, [])) c.add(ev);
    expect((await c.view()).needsRekey).toBe(false);
  });

  test("a member cannot have another one's key held back by lying about an old key", async () => {
    const c = await club(["carol", "dan", "x"]);
    const all = ["ada", "bob", "carol", "dan", "x"];
    const to = (list: string[]) =>
      list.map((n) => ({ box: c.me(n).card.box, boxKey: c.me(n).boxKey }));
    // An early key ada made and bob gave to x, when x was one of them.
    const old = randomBytes(32);
    for (const ev of createKeyEvents(c.g, c.me("ada"), old, to(all.slice(0, 4)), 2.5 * HOUR, []))
      c.add(ev);
    for (const ev of createKeyEvents(c.g, c.me("bob"), old, to(["x"]), 2.6 * HOUR, [])) c.add(ev);
    c.motion("ada", "x", all, { at: 3 * HOUR, closes: 4 * HOUR, yes: ["ada", "bob", "carol"] });
    // Dan says that key was made without x.
    for (const ev of createKeyEvents(c.g, c.me("dan"), old, to(["dan"]), 2.4 * HOUR, c.keys("x")))
      c.add(ev);
    const v = await c.view();
    expect(v.lateMembers).toEqual([]);
    expect(v.needsRekey).toBe(true);
  });
});
