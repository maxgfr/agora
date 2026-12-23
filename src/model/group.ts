/**
 * Folds a group's verified events into what the app shows: who is a member,
 * each poll's tally, each action's pledges, which keys this device holds.
 * Pure and deterministic: two devices holding the same events agree.
 *
 * The roster is replayed in time order. An admission counts if its vouchers
 * were members at that moment (k of them, or every member while the group is
 * smaller than k) or if it carries a ticket from one of the group's
 * organizers. A poll or action counts if its whole ring was made of members
 * when it was created. A motion to exclude takes effect when it closes with
 * "yes" from more than half of its ring.
 *
 * Those are the first membership rules, kept as they were for groups made with
 * them. Groups made since, and groups moved by their founder with everyone's
 * device agreeing (./move.ts), use the second rules: see ./roster.ts for who
 * is in, ./keys.ts for the keys.
 */
import { keyImage } from "../crypto/ristretto";
import { boxOpen, type GroupKeys, keyId } from "../crypto/seal";
import { type Bytes, fromB64u, toHex } from "../lib/bytes";
import type { Me } from "./author";
import {
  type Action,
  type Admit,
  type AgoraEvent,
  boxContext,
  type Genesis,
  type KeyEvent,
  MAX_PAST,
  MAX_SEEN,
  type MemberCard,
  type PassBatch,
  type Pledge,
  type Policy,
  type Poll,
  pastContext,
  pledgeTag,
  SKEW_MS,
  type Vote,
  voteTag,
} from "./events";
import { type KeyState, readKeys } from "./keys";
import {
  buildRoster,
  type Motion,
  readWitnesses,
  type Verdict,
  votesNeeded,
  type Witnesses,
} from "./roster";

export interface MemberView extends MemberCard {
  /** The member's pqbox KEM public key (checked against the card's `box`). */
  boxKey: string;
  via: "founder" | "vouch" | "ticket";
  vouchedBy: string[];
  issuer?: string;
  admittedAt: number;
  excludedAt?: number;
  /** Too few members' devices witnessed how they came in yet (see `toSecond` in ./session.ts). */
  unwitnessed?: boolean;
}

export interface PollView {
  id: string;
  poll: Poll;
  counts: number[];
  voters: number;
  closed: boolean;
  /** Members of the group when the poll was made, for "ring: 9 of 10 members". */
  rosterSize: number;
  mine?: { choice: number[]; seq: number };
  /** For a motion to exclude: whether it passed (once closed). */
  passed?: boolean;
  /** For a motion: "yes" votes it takes, and how many members its ring leaves out. */
  needed?: number;
  omitted?: number;
  /** A "yes" cannot be taken back. */
  yesStays?: boolean;
}

export interface ActionView {
  id: string;
  action: Action;
  pledged: number;
  reached: boolean;
  closed: boolean;
  rosterSize: number;
  mine?: { on: boolean; seq: number };
}

export interface GroupView {
  genesisId: string;
  genesis?: Genesis;
  policy?: Policy;
  members: MemberView[];
  excluded: MemberView[];
  polls: PollView[];
  actions: ActionView[];
  /** Every key this device can read with, by key id (the link key included). */
  keys: Map<string, Bytes>;
  /** The key new content is sealed with, if `writable`. */
  writeKey: Bytes;
  /** False if someone excluded may hold `writeKey`: another key is needed before writing. */
  writable: boolean;
  /** Whether this member's key would count (not while an exclusion did not know of them). */
  mayRekey: boolean;
  me?: MemberView;
  /** An exclusion took effect and no new key followed it. */
  needsRekey: boolean;
  /** Members missing the current key (admitted after the last rekey). */
  needsGrant: MemberView[];
  /** Earlier keys this device holds and nobody gave to a member yet: their ids, by member. */
  needsPast: ReadonlyMap<string, readonly string[]>;
  /** Members an exclusion did not know of, without a key since: a member has to decide. */
  lateMembers: MemberView[];
  /** The membership rules in force. */
  rules: 1 | 2;
  /** The `rules` event an older group moved with. */
  rulesId?: string;
  /** Motions to exclude that are open or passed: what a new event says it has seen. */
  motions: string[];
  /** Every motion known, whatever became of it. */
  knownMotions: ReadonlySet<string>;
  /** Whose devices saw which result: some may be about motions this device cannot read yet. */
  witnesses: Witnesses;
  /** The current key, when it is not the link key. */
  currentKey?: Bytes;
  /** Second rules: whom that key was made without. */
  currentKeyOut: string[];
  /** Entry password batches from the group's organizers. */
  passBatches: PassBatchView[];
}

interface Item {
  at: number;
  id: string;
  ev: Admit | Poll | Action | KeyEvent | PassBatch;
}

export interface PassBatchView {
  id: string;
  batch: PassBatch;
  /** Passwords of the batch already used (which ones, nobody can tell). */
  used: number;
  /** Key images already spent, to tell a newcomer their password was used. */
  spent: Set<string>;
}

/** Members' devices that witness who used an entry password. */
const PASS_WITNESSES = 2;
/** First rules: keys given to someone excluded that the group replaces, after one exclusion. */
const MAX_SPOILED = 2;

const imageOf = (sig: string) => toHex(fromB64u(sig).subarray(0, 32));

/** Latest entry per key image: highest seq, then lowest id. */
function latestByImage<T extends Vote | Pledge>(entries: [string, T][]): Map<string, T> {
  const best = new Map<string, [string, T]>();
  for (const [id, ev] of entries) {
    const img = imageOf(ev.sig);
    const cur = best.get(img);
    if (!cur || ev.seq > cur[1].seq || (ev.seq === cur[1].seq && id < cur[0]))
      best.set(img, [id, ev]);
  }
  return new Map([...best].map(([img, [, ev]]) => [img, ev]));
}

export function fold(
  g: GroupKeys,
  genesisId: string,
  events: ReadonlyMap<string, AgoraEvent>,
  valid: ReadonlySet<string>,
  me: Me | undefined,
  now = Date.now(),
  /** Our key images by tag, kept across folds (each costs a hash to the curve and a product). */
  images: Map<string, string> = new Map(),
  /** For a group made under the first rules: the `rules` event this device follows (./move.ts). */
  follow?: string,
  /** Boxes to us already opened, kept across folds: opening one takes most of a fold's time. */
  boxes: Map<string, Bytes | null> = new Map(),
): GroupView {
  const myImage = (kind: string, id: string, tag: Uint8Array): string => {
    const k = `${kind}:${id}`;
    let img = images.get(k);
    if (img === undefined && me) {
      img = toHex(keyImage(me.sign.secret, tag));
      images.set(k, img);
    }
    return img ?? "";
  };
  /** Opens box `i` of an event (its id says what is in it, and for what). */
  const openOnce = (id: string, secret: Bytes, box: string, context: Uint8Array) => {
    let opened = boxes.get(id);
    if (opened === undefined) {
      opened = boxOpen(secret, fromB64u(box), context);
      boxes.set(id, opened);
    }
    return opened;
  };
  const linkKid = keyId(g.linkKey);
  const view: GroupView = {
    genesisId,
    members: [],
    excluded: [],
    polls: [],
    actions: [],
    keys: new Map([[linkKid, g.linkKey]]),
    writeKey: g.linkKey,
    writable: true,
    mayRekey: false,
    needsRekey: false,
    needsGrant: [],
    needsPast: new Map(),
    lateMembers: [],
    rules: 1,
    motions: [],
    knownMotions: new Set(),
    witnesses: new Map(),
    currentKeyOut: [],
    passBatches: [],
  };
  const genesis = events.get(genesisId);
  if (genesis?.t !== "genesis" && genesis?.t !== "genesis/2") return view;
  if (!valid.has(genesisId)) return view;
  view.genesis = genesis;
  view.witnesses = readWitnesses(events, valid);
  view.policy = genesis.policy;
  const policy = genesis.policy;

  // Votes and pledges by target.
  const votes = new Map<string, [string, Vote][]>();
  const pledges = new Map<string, [string, Pledge][]>();
  const items: Item[] = [];
  for (const [id, ev] of events) {
    if (!valid.has(id)) continue;
    if (ev.t === "vote") {
      const list = votes.get(ev.poll) ?? [];
      list.push([id, ev]);
      votes.set(ev.poll, list);
    } else if (ev.t === "pledge") {
      const list = pledges.get(ev.action) ?? [];
      list.push([id, ev]);
      pledges.set(ev.action, list);
    } else if (ev.t === "admit") items.push({ at: ev.ts, id, ev });
    // A batch counts a little before its own time: an admission may follow it closely.
    else if (ev.t === "passes") items.push({ at: ev.ts - SKEW_MS, id, ev });
    else if (ev.t === "poll" || ev.t === "action" || ev.t === "key")
      items.push({ at: ev.ts + SKEW_MS, id, ev });
  }
  items.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // The second rules: from the genesis, or from the point the founder fixed.
  const followed = genesis.t === "genesis" && follow ? events.get(follow) : undefined;
  const move = followed?.t === "rules" && valid.has(follow as string) ? followed : undefined;
  view.rules = genesis.t === "genesis/2" || move ? 2 : 1;
  if (move) view.rulesId = follow as string;

  const roster = new Map<string, MemberView>();
  const batches = new Map<string, PassBatchView>();
  const burned = new Set<string>();
  roster.set(genesis.founder.key, {
    ...genesis.founder,
    boxKey: genesis.boxKey,
    via: "founder",
    vouchedBy: [],
    admittedAt: genesis.ts,
  });
  const isMember = (key: string, at: number) => {
    const m = roster.get(key);
    return !!m && (m.excludedAt === undefined || m.excludedAt > at);
  };
  const current = () => [...roster.values()].filter((m) => m.excludedAt === undefined);

  // Under the second rules a "yes" to an exclusion stays: dating a change of mind before the closing
  // would bring back someone who is out. A motion made before a group moved is counted as it was.
  const yesStays = (poll: Poll) =>
    view.rules === 2 && !!poll.exclude && (!!poll.seen || genesis.t === "genesis/2");
  const tallyPoll = (id: string, poll: Poll) => {
    const inTime = (votes.get(id) ?? []).filter(([, v]) => v.ts <= poll.closes);
    const latest = latestByImage(inTime);
    if (yesStays(poll))
      for (const [, v] of inTime) {
        const last = latest.get(imageOf(v.sig)) as Vote;
        if (v.choice[0] === 0) latest.set(imageOf(v.sig), { ...v, seq: last.seq });
      }
    const counts = new Array<number>(poll.options.length).fill(0);
    for (const v of latest.values()) {
      for (const c of v.choice) if (c < counts.length) counts[c] = (counts[c] ?? 0) + 1;
    }
    return { counts, voters: latest.size, latest };
  };

  // Motions to exclude, applied once their closing time is passed in the replay.
  const motions: { at: number; id: string; poll: Poll }[] = [];
  let lastExclusion = -1;
  const applyMotions = (upTo: number) => {
    motions.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    while (motions.length && (motions[0] as (typeof motions)[number]).at <= upTo) {
      const m = motions.shift() as (typeof motions)[number];
      const { counts } = tallyPoll(m.id, m.poll);
      const target = m.poll.exclude as string;
      const member = roster.get(target);
      if ((counts[0] ?? 0) * 2 > m.poll.ring.length && member && member.excludedAt === undefined) {
        member.excludedAt = m.at;
        burned.add(target);
        lastExclusion = Math.max(lastExclusion, m.at);
      }
    }
  };

  const validPolls: { id: string; poll: Poll; rosterSize: number }[] = [];
  const validActions: { id: string; action: Action; rosterSize: number }[] = [];
  const keyEvents: { id: string; ev: KeyEvent }[] = [];
  const verdicts = new Map<string, Verdict>();
  /** The state of the keys, under the second rules. */
  let keyState: KeyState | undefined;

  const replaySecond = () => {
    const from = move;
    const admits: [string, Admit][] = [];
    const known: Motion[] = [];
    for (const it of items) {
      if (it.ev.t === "admit") admits.push([it.id, it.ev]);
      else if (it.ev.t === "passes" && policy.issuers.includes(it.ev.issuer))
        batches.set(it.id, { id: it.id, batch: it.ev, used: 0, spent: new Set() });
      else if (it.ev.t === "poll" && it.ev.exclude) {
        // One that already took effect under the first rules is in the roster the move fixed.
        if (from?.excluded.some((x) => x.key === (it.ev as Poll).exclude)) continue;
        const yes = tallyPoll(it.id, it.ev).counts[0] ?? 0;
        known.push({ id: it.id, poll: it.ev, target: it.ev.exclude, yes });
      }
    }
    const vouches = [];
    for (const [id, ev] of events) if (ev.t === "vouch" && valid.has(id)) vouches.push(ev);
    const passImage = (a: Admit) => {
      if (!a.pass || !batches.has(a.pass.batch)) return undefined;
      return `${a.pass.batch}:${imageOf(a.pass.sig)}`;
    };
    const r = buildRoster({
      roots: from ? from.members : [genesis.founder.key],
      burned: new Set(from?.excluded.map((x) => x.key)),
      policy,
      admits,
      vouches,
      motions: known,
      witnesses: view.witnesses,
      passImage,
      oldVouches: !!from,
      now,
    });
    // Who the people of the first rules are: their admission says, whether or not it would count.
    const first = new Map<string, Admit>();
    for (const [, a] of admits) if (!first.has(a.member.key)) first.set(a.member.key, a);
    const viewOf = (key: string): MemberView => {
      const s = r.standings.get(key) ?? r.ever.get(key);
      if (key === genesis.founder.key)
        return {
          ...genesis.founder,
          boxKey: genesis.boxKey,
          via: "founder",
          vouchedBy: [],
          admittedAt: genesis.ts,
        };
      const a = s?.admit ?? first.get(key);
      if (!a) return { key, box: "", boxKey: "", via: "vouch", vouchedBy: [], admittedAt: 0 };
      const by = s?.via === "vouch" ? s.backers : a.vouches.map((v) => v.by);
      const m: MemberView = {
        ...a.member,
        boxKey: a.boxKey,
        via: by.length ? "vouch" : "ticket",
        vouchedBy: by,
        admittedAt: a.ts,
      };
      const issuer = a.ticket?.issuer ?? (a.pass && batches.get(a.pass.batch)?.batch.issuer);
      if (!by.length && issuer) m.issuer = issuer;
      return m;
    };
    for (const { key, at } of from?.excluded ?? [])
      roster.set(key, { ...viewOf(key), excludedAt: at });
    // Whoever a motion excluded is out by name, even once nobody left stands behind them: the next
    // keys have to leave them out.
    for (const key of new Set([...r.standings.keys(), ...r.excluded.keys()])) {
      const m = viewOf(key);
      const at = r.excluded.get(key);
      if (at !== undefined) m.excludedAt = at;
      const s = r.standings.get(key);
      const witnesses = new Set(
        vouches
          .filter((v) => v.for.key === key && v.by !== key && r.standings.has(v.by))
          .map((v) => v.by),
      );
      for (const by of s?.backers ?? []) witnesses.delete(by);
      if (witnesses.size < (s?.via === "pass" ? PASS_WITNESSES : s?.need === 1 ? 1 : 0))
        m.unwitnessed = true;
      roster.set(key, m);
    }
    for (const at of [...r.excluded.values(), ...(from?.excluded ?? []).map((x) => x.at)])
      lastExclusion = Math.max(lastExclusion, at);
    for (const [id, v] of r.verdicts) verdicts.set(id, v);
    for (const [, a] of admits) {
      const pb = a.pass ? batches.get(a.pass.batch) : undefined;
      const image = a.pass ? imageOf(a.pass.sig) : "";
      if (!pb || pb.spent.has(image) || !(r.ever.has(a.member.key) || roster.has(a.member.key)))
        continue;
      pb.spent.add(image);
      pb.used++;
    }
    view.knownMotions = new Set(verdicts.keys());
    const rank = (id: string) => (verdicts.get(id)?.passed ? 1 : 0);
    view.motions = known
      .filter((m) => rank(m.id) || (now < m.poll.closes && verdicts.get(m.id)?.sound))
      .sort((a, b) => rank(b.id) - rank(a.id) || b.yes - a.yes || (a.id < b.id ? -1 : 1))
      .slice(0, MAX_SEEN)
      .map((m) => m.id)
      .sort();

    // A poll made before someone's admission stopped counting stays readable.
    const wasMember = (key: string, at: number) =>
      roster.has(key) ? isMember(key, at) : r.ever.has(key);
    for (const { id, ev } of items) {
      if (ev.t === "poll" || ev.t === "action") {
        // A motion that counts shows, even if someone in its ring turns out to have been excluded.
        const counts = ev.t === "poll" && verdicts.get(id)?.sound;
        if (!counts && !ev.ring.every((k) => wasMember(k, ev.ts))) continue;
        let rosterSize = 0;
        for (const m of roster.values())
          if (m.admittedAt <= ev.ts + SKEW_MS && isMember(m.key, ev.ts)) rosterSize++;
        if (ev.t === "poll") validPolls.push({ id, poll: ev, rosterSize });
        else validActions.push({ id, action: ev, rosterSize });
        // Whoever is or was a member may have boxed us a key to read with.
      } else if (ev.t === "key" && (roster.has(ev.by) || r.ever.has(ev.by)))
        keyEvents.push({ id, ev });
    }
    const boxes = (out: boolean) =>
      new Map(
        [...roster.values()]
          .filter((m) => (m.excludedAt !== undefined) === out)
          .map((m) => [m.key, m.box]),
      );
    keyState = readKeys({
      events: keyEvents,
      members: boxes(false),
      out: boxes(true),
      missed: r.late,
    });
  };

  if (view.rules === 2) replaySecond();
  else
    for (const it of items) {
      applyMotions(Math.min(it.at, now));
      const ev = it.ev;
      if (ev.t === "admit") {
        const key = ev.member.key;
        if (roster.has(key) || burned.has(key)) continue;
        const members = current();
        const vouchers = [...new Set(ev.vouches.map((v) => v.by))].filter(
          (k) => k !== key && isMember(k, ev.ts),
        );
        const need = Math.min(policy.vouches, members.length);
        const byVouch = policy.vouches > 0 && need > 0 && vouchers.length >= need;
        const byTicket = !!ev.ticket && policy.issuers.includes(ev.ticket.issuer);
        // An entry password: from a batch of the group's organizers, never used before.
        const pb = ev.pass ? batches.get(ev.pass.batch) : undefined;
        const passImage = ev.pass ? imageOf(ev.pass.sig) : "";
        const byPass = !!pb && !pb.spent.has(passImage);
        if (!byVouch && !byTicket && !byPass) continue;
        if (!byVouch && !byTicket && pb) {
          pb.spent.add(passImage);
          pb.used++;
        }
        const m: MemberView = {
          ...ev.member,
          boxKey: ev.boxKey,
          via: byVouch ? "vouch" : "ticket",
          vouchedBy: byVouch ? vouchers : [],
          admittedAt: ev.ts,
        };
        if (!byVouch && ev.ticket) m.issuer = ev.ticket.issuer;
        else if (!byVouch && !byTicket && pb) m.issuer = pb.batch.issuer;
        roster.set(key, m);
      } else if (ev.t === "passes") {
        if (policy.issuers.includes(ev.issuer))
          batches.set(it.id, { id: it.id, batch: ev, used: 0, spent: new Set() });
      } else if (ev.t === "poll" || ev.t === "action") {
        if (!ev.ring.every((k) => isMember(k, ev.ts))) continue;
        const rosterSize = current().length;
        if (ev.t === "poll") {
          validPolls.push({ id: it.id, poll: ev, rosterSize });
          if (ev.exclude) motions.push({ at: ev.closes, id: it.id, poll: ev });
        } else validActions.push({ id: it.id, action: ev, rosterSize });
      } else if (ev.t === "key") {
        if (isMember(ev.by, ev.ts)) keyEvents.push({ id: it.id, ev });
      }
    }
  if (view.rules === 1) applyMotions(now);
  view.passBatches = [...batches.values()];

  for (const m of roster.values())
    (m.excludedAt === undefined ? view.members : view.excluded).push(m);
  const byTime = (a: MemberView, b: MemberView) => a.admittedAt - b.admittedAt;
  view.members.sort(byTime);
  view.excluded.sort(byTime);
  const myKey = me?.card.key;
  const meView = myKey ? roster.get(myKey) : undefined;
  if (meView && meView.excludedAt === undefined) view.me = meView;

  // Polls and actions.
  for (const { id, poll, rosterSize } of validPolls) {
    const { counts, voters, latest } = tallyPoll(id, poll);
    const pv: PollView = { id, poll, counts, voters, closed: now >= poll.closes, rosterSize };
    if (me && poll.ring.includes(me.card.key)) {
      const mine = latest.get(myImage("vote", id, voteTag(g.groupId, id)));
      if (mine) pv.mine = { choice: mine.choice, seq: mine.seq };
    }
    if (poll.exclude) {
      const verdict = verdicts.get(id);
      pv.needed = verdict?.needed ?? votesNeeded(poll.ring.length);
      pv.omitted = verdict?.omitted.length ?? 0;
      pv.yesStays = yesStays(poll);
      if (pv.closed) pv.passed = verdict?.passed ?? (counts[0] ?? 0) >= pv.needed;
    }
    view.polls.push(pv);
  }
  view.polls.sort((a, b) => b.poll.ts - a.poll.ts);
  for (const { id, action, rosterSize } of validActions) {
    const inTime = (pledges.get(id) ?? []).filter(([, p]) => p.ts <= action.closes);
    const latest = latestByImage(inTime);
    let pledged = 0;
    for (const p of latest.values()) if (p.on) pledged++;
    const av: ActionView = {
      id,
      action,
      pledged,
      reached: pledged >= action.threshold,
      closed: now >= action.closes,
      rosterSize,
    };
    if (me && action.ring.includes(me.card.key)) {
      const mine = latest.get(myImage("pledge", id, pledgeTag(g.groupId, id)));
      if (mine) av.mine = { on: mine.on, seq: mine.seq };
    }
    view.actions.push(av);
  }
  view.actions.sort((a, b) => b.action.ts - a.action.ts);

  // Keys: open what was boxed to us; the newest key we hold is the one we write with.
  keyEvents.sort((a, b) => a.ev.ts - b.ev.ts || (a.id < b.id ? -1 : 1));
  if (me) {
    const myBox = me.card.box;
    let newest = -1;
    for (const { id, ev } of keyEvents) {
      const box = ev.boxes.find((b) => b.to === myBox);
      if (!box) continue;
      let key = view.keys.get(ev.kid);
      if (!key) {
        const opened = openOnce(id, me.box.secret, box.box, boxContext(g.groupId, ev.kid));
        if (!opened || keyId(opened) !== ev.kid) continue;
        key = opened;
        view.keys.set(ev.kid, key);
      }
      if (ev.ts >= newest) {
        newest = ev.ts;
        view.writeKey = key;
      }
    }
    for (const { id, ev } of keyEvents)
      for (const [i, p] of (ev.past ?? []).entries()) {
        if (p.to !== myBox || p.kids.every((kid) => view.keys.has(kid))) continue;
        const context = pastContext(g.groupId, p.kids);
        const opened = openOnce(`${id}:${i}`, me.box.secret, p.box, context);
        if (opened?.length !== p.kids.length * 32) continue;
        p.kids.forEach((kid, i) => {
          const key = opened.slice(i * 32, i * 32 + 32);
          if (keyId(key) === kid) view.keys.set(kid, key);
        });
      }
  }
  /**
   * Whoever has the current key gets the earlier ones: a motion to exclude is sealed with the key of
   * its time, so without them two members would not see the same people out.
   */
  const past = (members: readonly MemberView[], current: Bytes) => {
    const given = new Map<string, Set<string>>();
    const give = (to: string, kid: string) =>
      given.set(to, (given.get(to) ?? new Set<string>()).add(kid));
    for (const { ev } of keyEvents) {
      for (const b of ev.boxes) give(b.to, ev.kid);
      for (const p of ev.past ?? []) for (const kid of p.kids) give(p.to, kid);
    }
    const known = keyEvents.flatMap(({ ev }) => [
      ...(ev.past ?? []).flatMap((p) => p.kids),
      ev.kid,
    ]);
    const kids = [...new Set(known)].filter((kid) => view.keys.has(kid) && kid !== keyId(current));
    const out = new Map<string, string[]>();
    for (const m of members) {
      const lacks = kids.filter((kid) => !given.get(m.box)?.has(kid)).slice(-MAX_PAST);
      if (m.boxKey && lacks.length) out.set(m.key, lacks);
    }
    return out;
  };
  if (keyState) {
    const { safe, covered, refused, late } = keyState;
    const isOut = view.excluded.length > 0;
    const held = safe.find((kid) => view.keys.has(kid));
    if (held !== undefined) view.writeKey = view.keys.get(held) as Bytes;
    else if (!isOut) view.writeKey = g.linkKey;
    view.writable = held !== undefined || !isOut;
    view.mayRekey = !!view.me && !late.has(view.me.key);
    view.needsRekey = isOut && safe.length === 0;
    const current = safe[0] === undefined ? undefined : view.keys.get(safe[0]);
    if (current) view.currentKey = current;
    view.currentKeyOut = [...refused];
    const without = safe.length ? view.members.filter((m) => !covered.has(m.box)) : [];
    // Whom the key was made without: excluded, as far as its author knew.
    const waits = (m: MemberView) => late.has(m.key) || (refused.has(m.key) && !covered.has(m.box));
    view.lateMembers = view.members.filter(waits);
    view.needsGrant = without.filter((m) => m.boxKey && !waits(m));
    // Even if there is none to write with: the keys of before a group moved, say.
    if (current || (safe.length === 0 && !isOut))
      view.needsPast = past(
        view.members.filter((m) => !waits(m)),
        current ?? g.linkKey,
      );
    return view;
  }
  // The group's current key: the newest key event made after the last exclusion.
  const after = keyEvents.filter((k) => k.ev.ts > lastExclusion);
  // A device that had not heard of an exclusion yet, or an app that cannot see it, may have boxed one
  // of those to who it was about: the group makes another, which every version takes for the current
  // one. Not forever: such an app would hand out each of them.
  const outside = new Set(view.excluded.map((m) => m.box));
  const spoiled = new Set(
    after.filter((k) => k.ev.boxes.some((b) => outside.has(b.to))).map((k) => k.ev.kid),
  );
  const bad = (kid: string) => spoiled.has(kid) && spoiled.size <= MAX_SPOILED;
  const mine = keyId(view.writeKey);
  view.mayRekey = !!view.me;
  view.writable = lastExclusion < 0 || (after.some((k) => k.ev.kid === mine) && !bad(mine));
  const latest = after[after.length - 1];
  view.needsRekey = lastExclusion >= 0 && (!latest || bad(latest.ev.kid));
  if (latest && !view.needsRekey) {
    const kid = latest.ev.kid;
    const key = view.keys.get(kid);
    if (key) view.currentKey = key;
    const covered = new Set<string>();
    for (const { ev } of after) if (ev.kid === kid) for (const b of ev.boxes) covered.add(b.to);
    view.needsGrant = view.members.filter((m) => !covered.has(m.box));
    if (key) view.needsPast = past(view.members, key);
  }
  return view;
}

/** The ring a new poll or action should use: every current member. */
export function currentRing(view: GroupView): string[] {
  return view.members.map((m) => m.key).sort();
}
