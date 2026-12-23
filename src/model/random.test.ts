/**
 * Random histories over several devices: people come in, polls, votes, exclusions, keys, moves to
 * the second rules, while devices go offline and hear of things late, in any order. In the end every
 * device must agree on the members, the votes and the key; nobody may be lost on the way, nor an
 * exclusion most devices saw be undone by who comes in later; and nothing written by a device that
 * knew of an exclusion may open for the person excluded.
 *
 * A history is the same every time: its seed decides what happens, and with AGORA_RANDOM_KEYS (0
 * unless given) every key and id. AGORA_RANDOM_SEED runs one again, and a failure says with what;
 * AGORA_RANDOM_RUNS runs more of them.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type App, type Device, drawFrom, Group, give, idle, opens } from "../../test/devices";
import { keyId, open } from "../crypto/seal";
import { fromB64u } from "../lib/bytes";
import type { AgoraEvent } from "./events";
import type { PollView } from "./group";

const RUNS = Number(process.env.AGORA_RANDOM_RUNS ?? 3);
const SEED = process.env.AGORA_RANDOM_SEED;
const KEYS = process.env.AGORA_RANDOM_KEYS ?? "0";
/**
 * Someone let in by a member excluded since, lost once that member's voucher was excluded too; an
 * exclusion nobody told the next key's author of; an action sealed with a key of before a move (with
 * its neighbour).
 */
const ONCE_FAILED = [4, 24, 25, 26];

function dice(seed: number) {
  let s = seed | 0;
  const next = (n: number) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pick = <T>(l: readonly T[]): T => l[next(l.length)] as T;
  const shuffle = <T>(l: readonly T[]): T[] => {
    const out = [...l];
    for (let i = out.length - 1; i > 0; i--) {
      const j = next(i + 1);
      [out[i], out[j]] = [out[j] as T, out[i] as T];
    }
    return out;
  };
  return { next, pick, shuffle };
}

const view = (d: Device) => {
  const v = d.s.view.value;
  if (!v) throw new Error("no view");
  return v;
};
const isIn = (d: Device) => !!view(d).me;

/** What every member's device must agree on. */
const shape = (d: Device) => {
  const v = view(d);
  return JSON.stringify({
    // The published app says nothing of what it does not know.
    rules: [v.rules ?? 1, v.rulesId],
    members: v.members.map((m) => m.key).sort(),
    excluded: v.excluded.map((m) => [m.key, m.excludedAt]).sort(),
    polls: v.polls.map((p) => [p.id, p.counts, p.passed]).sort(),
    actions: v.actions.map((a) => [a.id, a.pledged]).sort(),
    late: (v.lateMembers ?? []).map((m) => m.key).sort(),
    rekey: v.needsRekey,
    grant: v.needsGrant.map((m) => m.key).sort(),
    key: v.currentKey ? keyId(v.currentKey) : "link",
  });
};

interface Kind {
  apps: readonly App[];
  rules: 1 | 2;
  vouches: number;
  move: boolean;
  /** The founder is an organizer: half of the newcomers come in with a ticket. */
  tickets?: boolean;
}

/**
 * Exclusions that most of those they concern know of, all devices being up to date, even with one
 * more member who never heard of them.
 */
function settled(d: Device): string[] {
  const v = view(d);
  const { events } = d.s as unknown as { events: ReadonlyMap<string, AgoraEvent> };
  const admits = [...events.values()].flatMap((ev) => (ev.t === "admit" ? [ev] : []));
  const heard = (key: string, id: string) =>
    admits.some((a) => a.member.key === key && [a, ...a.vouches].some((x) => x.seen?.includes(id)));
  const sure = v.polls.filter((p) => {
    if (!p.passed) return false;
    const rest = [...v.members, ...v.excluded].filter(
      (m) => !p.poll.ring.includes(m.key) && !heard(m.key, p.id),
    );
    const all = p.poll.ring.length + rest.length + 1;
    return v.members.filter((m) => p.poll.ring.includes(m.key)).length * 2 > all;
  });
  return [...new Set(sure.map((p) => p.poll.exclude as string))].sort();
}

let group: Group | undefined;
let ownDraw = () => {};
afterEach(() => {
  group?.close();
  ownDraw();
});

async function history(what: string, seed: number, kind: Kind): Promise<void> {
  ownDraw = drawFrom(`${what}/${seed}/${KEYS}`);
  const { next, pick, shuffle } = dice(seed);
  const g = await Group.found("m0", {
    app: pick(kind.apps),
    vouches: kind.vouches,
    rules: kind.rules,
    tickets: !!kind.tickets,
  });
  group = g;
  const everybody = ["m0"];
  /** What was written, and whom its author knew to be out. */
  const written: { by: string; title: string; out: string[] }[] = [];
  const online = () => g.all.filter((d) => !offline.has(d.name));
  const offline = new Set<string>();
  const chat = async (d: Device) => {
    const others = online().filter((x) => x !== d);
    if (offline.has(d.name) || !others.length) return;
    const from = pick(others);
    // Part of what the other holds, in any order: the rest comes some other time.
    await give(from, d, (w) => shuffle(w).slice(0, 1 + next(w.length)));
    if (next(2)) await give(d, from, shuffle);
    await idle(d);
    await idle(from);
  };
  const vote = async (x: Device, about: (p: PollView) => boolean = () => true) => {
    const me = x.s.me.card.key;
    const open = view(x).polls.filter(
      (p) => !p.closed && p.poll.exclude !== me && p.poll.ring.includes(me) && about(p),
    );
    if (!open.length || !isIn(x)) return;
    const id = pick(open).id;
    const choice = [next(5) ? 0 : 1];
    // Not a member any more, maybe, since a motion closed.
    await (async () => x.s.vote(id, choice))().catch(needsKey);
  };
  const admit = async () => {
    const name = `m${everybody.length}`;
    everybody.push(name);
    const d = await g.add(name, pick(kind.apps));
    const by = shuffle(online().filter((x) => x !== d && isIn(x))).slice(0, 2);
    for (const v of by) {
      await give(v, d);
      await idle(d);
    }
    if (kind.tickets && next(2)) {
      await g.ticket(d);
      for (const v of by) await give(d, v, shuffle);
    } else for (const v of by) await v.s.vouch(d.s.me.card);
    for (const v of by) await give(v, d, shuffle);
    await idle(d);
  };
  for (let i = 0; i < 4; i++) {
    await admit();
    await g.settle();
  }
  for (let step = 0; step < 34; step++) {
    g.clock.pass(1000 + next(20_000));
    const active = online().filter(isIn);
    if (!active.length) {
      offline.clear();
      continue;
    }
    const d = pick(active);
    const roll = next(20);
    if (roll < 7) for (const x of shuffle(g.all).slice(0, 3)) await chat(x);
    else if (roll < 9) await d.s.maintain();
    else if (roll === 9 && everybody.length < 8) await admit();
    else if (roll === 10) {
      const x = pick(g.all).name;
      if (offline.has(x)) offline.delete(x);
      else if (offline.size < 2) offline.add(x);
    } else if (roll < 13) {
      const target = pick(view(d).members);
      await d.s
        .createPoll({
          q: `Exclude ${target.name}?`,
          options: ["yes", "no"],
          multi: false,
          closes: Date.now() + 40_000 + next(60_000),
          exclude: target.key,
        })
        .catch(needsKey);
      // Half of the time those online hear of it at once, and most agree.
      if (view(d).members.length > 3 && next(2))
        for (const x of active) {
          if (x !== d) await give(d, x, shuffle);
          await idle(x);
          await vote(x, (p) => p.poll.exclude === target.key);
        }
    } else if (roll === 13)
      await d.s
        .createPoll({
          q: `Q${step}`,
          options: ["a", "b"],
          multi: false,
          closes: Date.now() + 100_000,
        })
        .catch(needsKey);
    else if (roll < 18) {
      for (const x of active) await vote(x);
    } else if (kind.move && d.app === "old") {
      await g.restart(d.name, "new");
    } else if (kind.move) {
      const founder = g.d("m0");
      if (founder.app === "new" && isIn(founder) && view(founder).rules === 1)
        await founder.s.moveToSecondRules();
    } else await d.s.maintain();
    // Whoever writes knows what their device knows.
    const w = pick(online());
    if (isIn(w)) {
      const title = `t${step}`;
      const before = view(w).excluded.length;
      await g.write(w.name, title).then(() => {
        const v = view(w);
        // The published app writes with the old key until someone's device made a new one, and does
        // not mind who was given that one.
        if (w.app === "new" || (before && !v.needsRekey && v.currentKey && clean(w)))
          written.push({ by: w.name, title, out: v.excluded.map((m) => m.key) });
      }, needsKey);
    }
  }
  // Everybody is back, every motion closed.
  offline.clear();
  g.clock.pass(200_000);
  if (kind.move) for (const d of [...g.all]) if (d.app === "old") await g.restart(d.name, "new");
  await g.settle();
  // A member confirms those an exclusion did not know of, if any.
  for (let i = 0; i < 6; i++) {
    const one = g.all.find((d) => isIn(d) && view(d).mayRekey && view(d).currentKey);
    const late = one && view(one).lateMembers[0];
    if (!one || !late) break;
    await one.s.giveKey(late.key);
    await g.settle();
  }
  const one = g.all.find((d) => isIn(d) && d.app === "new") ?? (g.all.find(isIn) as Device);
  const inside = g.all.filter(
    (d) =>
      view(one).members.some((m) => m.key === d.s.me.card.key) &&
      // The published app has no way to get the keys from before it came in: what was written with
      // them (a second exclusion, say) is not there for it.
      (d.app === "new" || [...view(one).keys.keys()].every((kid) => view(d).keys.has(kid))),
  );
  expect(inside.length).toBeGreaterThan(0);
  const want = shape(inside[0] as Device);
  for (const d of inside) expect([d.name, d.app, shape(d)]).toEqual([d.name, d.app, want]);
  // Those everyone saw come in are in, or out by a motion everyone still sees.
  const end = view(inside[0] as Device);
  const there = new Set([...end.members, ...end.excluded].map((m) => m.key));
  for (const n of everybody.slice(0, 5))
    expect([n, there.has(g.d(n).s.me.card.key)]).toEqual([n, true]);
  for (const m of end.excluded)
    expect([m.name, end.polls.some((p) => p.passed && p.poll.exclude === m.key)]).toEqual([
      m.name,
      true,
    ]);

  // Someone who never saw any of it, given all of it in any order, comes in and sees the same.
  const by = shuffle(inside.filter((d) => d.app === "new")).slice(0, 2);
  if (by.length) {
    const fresh = await g.add("fresh", "new", (by[0] as Device).s.invitation());
    const all: string[] = [];
    for (const d of g.all) all.push(...(await d.store.wires(d.s.record.id)));
    for (const w of shuffle(all)) await fresh.s.ingest(w, true);
    await idle(fresh);
    for (const d of by) await d.s.vouch(fresh.s.me.card);
    await g.settle();
    expect(isIn(fresh)).toBe(true);
    expect(shape(fresh)).toBe(shape(by[0] as Device));
  }

  // Nor does someone who comes in knowing nothing of the exclusions undo one.
  if (kind.tickets) {
    const some = inside[0] as Device;
    const out = settled(some);
    const late = await g.add("late");
    await give(g.d("m0"), late, (w) => w.slice(0, 1));
    await idle(late);
    await g.ticket(late);
    await g.settle();
    for (const key of out) expect(view(some).excluded.map((m) => m.key)).toContain(key);
  }

  // Whatever was written knowing of an exclusion stays closed to who was excluded.
  const v0 = view(inside[0] as Device);
  for (const { by, title, out } of written) {
    const wire = await wireOf(inside, title);
    for (const key of out) {
      if (!v0.excluded.some((m) => m.key === key)) continue;
      const x = g.all.find((d) => d.s.me.card.key === key) as Device;
      expect([by, title, x.name, wire !== undefined && opens(x, wire)]).toEqual([
        by,
        title,
        x.name,
        false,
      ]);
    }
  }
}

/** Whether nobody boxed this device's key to someone it knows to be excluded. */
function clean(d: Device): boolean {
  const { excluded, writeKey } = view(d);
  const kid = keyId(writeKey);
  const { events } = d.s as unknown as { events: ReadonlyMap<string, AgoraEvent> };
  return ![...events.values()].some(
    (ev) =>
      ev.t === "key" &&
      ev.kid === kid &&
      ev.boxes.some((b) => excluded.some((m) => m.box === b.to)),
  );
}

function needsKey(err: Error): void {
  if (!/give you the group's key|not a member|unknown poll/.test(err.message)) throw err;
}

/** The sealed event a title came in. */
async function wireOf(among: readonly Device[], title: string): Promise<string | undefined> {
  for (const d of among)
    for (const wire of await d.store.wires(d.s.record.id)) if (holds(d, wire, title)) return wire;
  return undefined;
}

function holds(d: Device, wire: string, title: string): boolean {
  const text = read(d, wire);
  return !!text?.includes(`"title":"${title}"`);
}

const cache = new WeakMap<Device, Map<string, string | null>>();
function read(d: Device, wire: string): string | null {
  const known = cache.get(d) ?? new Map<string, string | null>();
  cache.set(d, known);
  let text = known.get(wire);
  if (text === undefined) {
    text = opens(d, wire) ? openText(d, wire) : null;
    known.set(wire, text);
  }
  return text;
}
const openText = (d: Device, wire: string) =>
  new TextDecoder().decode(open(view(d).keys, d.s.g.groupId, fromB64u(wire)));

const KINDS: Record<string, Kind> = {
  "a new group": { apps: ["new"], rules: 2, vouches: 2, move: false },
  "a new group where one vouch is enough": { apps: ["new"], rules: 2, vouches: 1, move: false },
  "a new group with tickets": {
    apps: ["new"],
    rules: 2,
    vouches: 1,
    move: false,
    tickets: true,
  },
  "an older group that moves": { apps: ["old", "new"], rules: 1, vouches: 1, move: true },
  "an older group with old and new devices": {
    apps: ["old", "new"],
    rules: 1,
    vouches: 1,
    move: false,
  },
};

describe("random histories", () => {
  for (const [what, kind] of Object.entries(KINDS))
    for (const seed of SEED ? [Number(SEED)] : [...Array(RUNS).keys(), ...ONCE_FAILED])
      test(`${what}, seed ${seed}`, async () => {
        await history(what, seed, kind).catch((err) => {
          console.error(
            `again: AGORA_RANDOM_SEED=${seed} AGORA_RANDOM_KEYS=${KEYS} bun test src/model/random.test.ts -t "${what}, seed"`,
          );
          throw err;
        });
      }, 180_000);
});
