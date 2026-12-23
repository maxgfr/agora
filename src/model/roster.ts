/**
 * The second membership rules: who is in the group, from a set of events whose dates may lie.
 *
 * Nothing here depends on the order events arrived in, nor on the date an admission claims. Two
 * things replace dates. First, what an event says its author had seen (`seen`: the motions to
 * exclude; `of`: the whole roster, while it is small). Second, who stands behind whom: past the
 * first member, an admission needs two members' vouches, so every real member is tied to the
 * others by someone else than any one person. An excluded member who invents people afterwards
 * can only tie them to themselves.
 *
 * - A motion to exclude passes with more than half of the members it concerns, whatever ring its
 *   author chose: everyone in the group who does not say they came after it.
 * - A motion that passes fixes the roster: the excluded member's vouches only stand for the
 *   people in its ring.
 * - A result that the devices of most of those it concerns witnessed stays, whoever turns up later
 *   without having heard of it. Fewer do not count: they could have left the others out.
 *
 * PROTOCOL.md has the full rules, SECURITY.md what they cannot do.
 */
import {
  type Admit,
  type AgoraEvent,
  MIN_VOUCHES,
  type Policy,
  type Poll,
  type Vouch,
  type VouchEvent,
} from "./events";

/** A motion to exclude, with the "yes" votes counted. */
export interface Motion {
  id: string;
  poll: Poll;
  target: string;
  yes: number;
}

/** How someone is in the group. */
export interface Standing {
  key: string;
  /** Undefined for the members the rules start from. */
  admit?: Admit;
  via: "root" | "vouch" | "ticket" | "pass";
  /** Members whose vouches count. */
  backers: string[];
  /** Vouches it took. */
  need: number;
  /** Motions the newcomer or a voucher had seen: this admission came after them. */
  seen: ReadonlySet<string>;
}

export interface Verdict {
  passed: boolean;
  /** How many members the motion concerns, and how many "yes" it takes. */
  members: number;
  needed: number;
  /** Members it concerns that its author left out of the ring. */
  omitted: string[];
  /** False if its ring holds someone who was no member: it can never pass. */
  sound: boolean;
}

export interface RosterInput {
  /** Who the rules start from: the founder, or the members a `rules` event lists. */
  roots: readonly string[];
  /** Excluded before that point: never admitted again. */
  burned: ReadonlySet<string>;
  policy: Policy;
  admits: readonly [string, Admit][];
  vouches: readonly VouchEvent[];
  motions: readonly Motion[];
  /** Whose devices saw a motion pass. */
  witnesses: Witnesses;
  /** The key image an entry password leaves, if it is from one of the organizers' batches. */
  passImage: (admit: Admit) => string | undefined;
  /** Whether vouches that say nothing of what was seen count (groups made under the first rules). */
  oldVouches: boolean;
  now: number;
}

export interface Roster {
  standings: Map<string, Standing>;
  /** Excluded keys, with the moment the first motion that passed closed. */
  excluded: Map<string, number>;
  verdicts: Map<string, Verdict>;
  /**
   * Members a motion that passed did not know, with whom it excluded: they get no group key
   * without someone's say.
   */
  late: Map<string, string[]>;
  /** Everyone whose admission would hold had no motion passed. */
  ever: Map<string, Standing>;
}

export function votesNeeded(members: number): number {
  return Math.floor(members / 2) + 1;
}

/** By result (a motion, or a move to the second rules): the keys of those whose device saw it. */
export type Witnesses = ReadonlyMap<string, ReadonlySet<string>>;

export function readWitnesses(
  events: ReadonlyMap<string, AgoraEvent>,
  valid: ReadonlySet<string>,
): Witnesses {
  const out = new Map<string, Set<string>>();
  for (const [id, ev] of events)
    if (ev.t === "witness" && valid.has(id))
      out.set(ev.of, (out.get(ev.of) ?? new Set()).add(ev.by));
  return out;
}

/** Vouches an admission needs, whatever the group's size (0: vouching is off). */
export function vouchQuorum(policy: Policy): number {
  return policy.vouches === 0 ? 0 : Math.max(MIN_VOUCHES, policy.vouches);
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function buildRoster(input: RosterInput): Roster {
  const quorum = vouchQuorum(input.policy);
  const roots = new Set(input.roots);
  const motions = new Map(input.motions.map((m) => [m.id, m]));
  const rings = new Map(input.motions.map((m) => [m.id, new Set(m.poll.ring)]));
  const inRing = (m: Motion, key: string) => (rings.get(m.id) as Set<string>).has(key);
  const admits = [...input.admits].sort(
    ([ia, a], [ib, b]) => a.ts - b.ts || (ia < ib ? -1 : ia > ib ? 1 : 0),
  );
  const votesFor = new Map<string, VouchEvent[]>();
  for (const v of input.vouches) {
    const list = votesFor.get(v.for.key) ?? [];
    list.push(v);
    votesFor.set(v.for.key, list);
  }

  /**
   * Whether a motion that passed knew `key`: in its ring, or out already by a motion it had seen.
   * That one's ring then says whom they let in.
   */
  const knew = (m: Motion, key: string) =>
    inRing(m, key) ||
    (m.poll.seen ?? []).some((id) => motions.get(id)?.target === key && cache.get(id)?.passed);

  /** The vouches of `admit` that count, given who stands and which motions passed. */
  const count = (
    admit: Admit,
    standings: ReadonlyMap<string, Standing>,
    passed: readonly Motion[],
  ): { need: number; vouches: Vouch[] } | null => {
    if (quorum === 0) return null;
    const key = admit.member.key;
    const good = new Map<string, Vouch>();
    for (const v of admit.vouches) {
      if (v.by === key || good.has(v.by) || !standings.has(v.by)) continue;
      if (v.seen === undefined && !input.oldVouches) continue;
      // An excluded member's word stands only for the people the motion knew.
      if (passed.some((m) => m.target === v.by && !knew(m, key))) continue;
      good.set(v.by, v);
    }
    const vouches = [...good.values()];
    const given = vouches.filter((v) => !v.auto).length;
    if (vouches.length >= quorum && given >= input.policy.vouches) return { need: quorum, vouches };
    // A group smaller than the quorum: everyone in it, each saying who "everyone" was.
    const seen = new Set([...(admit.seen ?? []), ...vouches.flatMap((v) => v.seen ?? [])]);
    const fixed = passed.filter((m) => seen.has(m.id));
    const gone = new Set(passed.map((m) => m.target));
    for (const v of vouches) {
      if (!v.of || v.of.length >= quorum) continue;
      const of = v.of;
      const all = of.every((k) => good.get(k)?.of?.join() === of.join());
      const base = [
        ...[...roots].filter((k) => !fixed.some((m) => m.target === k)),
        ...fixed.flatMap((m) => m.poll.ring.filter((k) => !gone.has(k))),
      ];
      if (all && base.every((k) => of.includes(k)))
        return { need: of.length, vouches: of.map((k) => good.get(k) as Vouch) };
    }
    return null;
  };

  /** Everyone who stands once `passed` are applied (their targets included: see `gone`). */
  const standing = (passed: readonly Motion[], ring?: Motion): Map<string, Standing> => {
    // The ring only settles who an entry password belongs to.
    const id = `${passed.map((m) => m.id).join()}/${anyPass ? (ring?.id ?? "") : ""}`;
    let s = stood.get(id);
    if (!s) {
      s = stand(passed, ring);
      stood.set(id, s);
    }
    return s;
  };
  const stood = new Map<string, Map<string, Standing>>();
  const anyPass = admits.some(([, a]) => a.pass);
  const stand = (
    passed: readonly Motion[],
    ring?: Motion,
    /** Leave out the entry passwords two keys claim. */
    undisputed = false,
  ): Map<string, Standing> => {
    const known = [...passed]
      .sort((a, b) => a.poll.closes - b.poll.closes || byId(a, b))
      .concat(ring ? [ring] : []);
    // An entry password lets one key in: one a motion knew, else the one most members witnessed
    // (their devices do it by themselves). Someone who learns a spent password later, and dates
    // their entry before, has nobody to say so. The date only settles a tie.
    const witnesses = (
      key: string,
      among: readonly string[],
      sure: ReadonlyMap<string, Standing>,
    ) =>
      new Set(
        (votesFor.get(key) ?? [])
          .map((v) => v.by)
          .filter(
            (by) => sure.has(by) && !among.includes(by) && !passed.some((m) => m.target === by),
          ),
      ).size;
    const owner = new Map<string, string>();
    const claims = new Map<string, string[]>();
    for (const [, a] of admits) {
      const img = a.pass ? input.passImage(a) : undefined;
      if (img !== undefined) claims.set(img, [...(claims.get(img) ?? []), a.member.key]);
    }
    for (const [img, keys] of claims) {
      const among = [...new Set(keys)];
      if (among.length === 1) {
        owner.set(img, among[0] as string);
        continue;
      }
      const m = known.find((x) => among.some((k) => inRing(x, k)));
      if (m) owner.set(img, among.find((k) => inRing(m, k)) as string);
      else if (!undisputed) {
        const sure = stand(passed, ring, true);
        const seen = among.map((k) => witnesses(k, among, sure));
        owner.set(img, among[seen.indexOf(Math.max(...seen))] as string);
      }
    }
    const out = new Map<string, Standing>();
    for (const key of roots)
      out.set(key, { key, via: "root", backers: [], need: 0, seen: new Set() });
    const read = (a: Admit): Standing | null => {
      const key = a.member.key;
      const c = count(a, out, passed);
      if (c)
        return {
          key,
          admit: a,
          via: "vouch",
          backers: c.vouches.map((v) => v.by).sort(),
          need: c.need,
          seen: new Set([...(a.seen ?? []), ...c.vouches.flatMap((v) => v.seen ?? [])]),
        };
      const img = a.pass ? input.passImage(a) : undefined;
      const ticket = !!a.ticket && input.policy.issuers.includes(a.ticket.issuer);
      if (!ticket && (img === undefined || owner.get(img) !== key)) return null;
      return {
        key,
        admit: a,
        via: ticket ? "ticket" : "pass",
        backers: [],
        need: 0,
        seen: new Set(a.seen ?? []),
      };
    };
    for (let grew = true; grew; ) {
      grew = false;
      for (const [, a] of admits) {
        const key = a.member.key;
        if (out.has(key) || input.burned.has(key)) continue;
        const s = read(a);
        if (!s) continue;
        out.set(key, s);
        grew = true;
      }
    }
    // Everyone who can stand does: now each one's first admission that holds, whatever round it
    // was read in.
    const done = new Set<string>();
    for (const [, a] of admits) {
      const key = a.member.key;
      if (done.has(key) || roots.has(key) || !out.has(key)) continue;
      const s = read(a);
      if (!s) continue;
      out.set(key, s);
      done.add(key);
    }
    return out;
  };

  const cache = new Map<string, Verdict>();
  /** Motions that passed, in the order they were judged. */
  const accepted: Motion[] = [];
  const judge = (m: Motion): Verdict => {
    const known = cache.get(m.id);
    if (known) return known;
    // What had passed when it was made: it knew of it, and its ring leaves the target out. Ids are
    // hashes, so motions cannot form a loop.
    const before = (m.poll.seen ?? [])
      .map((id) => motions.get(id))
      .filter((x): x is Motion => !!x && !inRing(m, x.target) && judge(x).passed);
    const stands = standing(before, m);
    const gone = new Set(before.map((x) => x.target));
    const isIn = (k: string) => stands.has(k) && !gone.has(k);
    const concerned = concernedBy(m, stands, gone);
    const needed = votesNeeded(concerned.size);
    const sound = isIn(m.target) && m.poll.ring.every(isIn);
    // Voters who are only there through someone expelled since: their votes cannot be told apart
    // from the others, so as many "yes" are set aside.
    const still = standing(accepted);
    const lost = m.poll.ring.filter((k) => !still.has(k)).length;
    const enough = m.yes - lost >= votesNeeded(concerned.size - lost);
    const counted = m.yes >= needed && enough;
    // Members who turn up without having heard of it do not undo what most devices saw pass.
    const ringNeeds = votesNeeded(m.poll.ring.length);
    const saw = [...(input.witnesses.get(m.id) ?? [])].filter(
      (k) => k !== m.target && concerned.has(k) && still.has(k),
    );
    const kept = !counted && saw.length >= needed && m.yes >= ringNeeds;
    const verdict: Verdict = {
      passed: sound && input.now >= m.poll.closes && (counted || kept),
      members: concerned.size,
      needed: kept ? Math.min(needed, ringNeeds) : needed,
      omitted: kept ? [] : [...concerned].filter((k) => !inRing(m, k)).sort(),
      sound,
    };
    cache.set(m.id, verdict);
    if (verdict.passed) accepted.push(m);
    return verdict;
  };

  /**
   * The members a motion needs a majority of. Everyone in its ring; and everyone else in the
   * group who does not say they came after it, if members other than its target tie them to the
   * group. The date the motion claims plays no part.
   */
  const concernedBy = (
    m: Motion,
    stands: ReadonlyMap<string, Standing>,
    gone: ReadonlySet<string>,
  ): Set<string> => {
    const out = new Set([m.target, ...m.poll.ring].filter((k) => stands.has(k) && !gone.has(k)));
    const rest = new Map(
      [...stands].filter(([k, s]) => !out.has(k) && !gone.has(k) && !s.seen.has(m.id)),
    );
    for (const [k, s] of rest)
      if (s.via !== "vouch") {
        out.add(k);
        rest.delete(k);
      }
    const others = (k: string) => k !== m.target && out.has(k);
    for (let grew = true; grew; ) {
      grew = false;
      // Whom the people counted so far name as their own vouchers.
      const named = new Set<string>();
      for (const k of out)
        if (k !== m.target) for (const b of stands.get(k)?.backers ?? []) named.add(b);
      for (const [k, s] of rest) {
        const speak = new Set(s.backers.filter(others));
        for (const v of votesFor.get(k) ?? [])
          if (
            others(v.by) &&
            v.by !== k &&
            v.for.box === s.admit?.member.box &&
            !v.seen?.includes(m.id)
          )
            speak.add(v.by);
        // Let in by everyone in a one-member group: that member's word alone is not enough.
        if (s.need === 1) for (const b of s.backers) speak.delete(b);
        const tied = speak.size >= Math.max(1, s.need - 1);
        if (!tied && !named.has(k)) continue;
        out.add(k);
        rest.delete(k);
        grew = true;
      }
    }
    return out;
  };

  const verdicts = new Map<string, Verdict>();
  // Those against someone the rules start from go first: only they could have made up a crowd by
  // themselves, and it must not vote before we know they are out.
  const isRoot = (m: Motion) => (roots.has(m.target) ? 0 : 1);
  for (const m of [...motions.values()].sort((a, b) => isRoot(a) - isRoot(b) || byId(a, b)))
    verdicts.set(m.id, judge(m));
  const passed = [...motions.values()].filter((m) => verdicts.get(m.id)?.passed).sort(byId);
  const standings = passed.length ? standing(passed) : standing([]);
  const excluded = new Map<string, number>();
  for (const m of passed)
    excluded.set(m.target, Math.min(excluded.get(m.target) ?? m.poll.closes, m.poll.closes));
  const late = new Map<string, string[]>();
  for (const [key, s] of standings) {
    if (excluded.has(key) || s.via === "root") continue;
    // Unless a later one that passed knew them.
    const missed = passed.filter((m) => !inRing(m, key) && !s.seen.has(m.id));
    const settled = (m: Motion) =>
      passed.some((x) => x.poll.closes > m.poll.closes && inRing(x, key));
    const waits = missed.filter((m) => !settled(m)).map((m) => m.target);
    if (waits.length) late.set(key, [...new Set(waits)].sort());
  }
  return {
    standings,
    excluded,
    verdicts,
    late,
    ever: passed.length ? standing([]) : standings,
  };
}
