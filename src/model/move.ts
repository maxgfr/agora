/**
 * Moving an older group to the second membership rules: which of the founder's `rules` events, if
 * any, this device follows.
 *
 * A date never decides. The founder proposes a roster; the device of every member it lists signs
 * that it agrees, and only does so when it holds the very same members and exclusions, the founder
 * among the members. Once they all did, the founder's device witnesses it, unless she proposed
 * another since, then the others', unless the members changed. The move takes effect when more than
 * half of them did, and nothing that arrives later changes that. So:
 *
 * - a founder who was excluded cannot move anything, whatever date she gives: no device that knows
 *   of it agrees, and one that did not agree does not follow;
 * - nobody is left behind on an app that does not know the second rules: it cannot agree. An app
 *   that kept to the first rules would take an excluded person for a member, and hand them the key;
 * - an agreement that arrives late does not bring back a proposal the founder replaced.
 *
 * Someone who joins later never agreed to anything. The invitation says which move its author
 * follows. Without that, they follow the only one there is, if what they hold does not contradict it.
 */
import type { AgoraEvent, RulesEvent } from "./events";
import { readWitnesses, votesNeeded } from "./roster";

export interface Move {
  id: string;
  ev: RulesEvent;
  /** Members it lists whose device agreed (its author did by signing it). */
  agreed: Set<string>;
  /** Members it lists whose device did not (yet). */
  missing: string[];
  /** Members it lists whose device saw that nobody was missing. */
  witnessed: Set<string>;
  /** Most of them did: it takes effect. */
  inForce: boolean;
}

/** The founder's proposals, and who agreed to each. */
export function readMoves(
  events: ReadonlyMap<string, AgoraEvent>,
  valid: ReadonlySet<string>,
  founder: string,
): Move[] {
  const moves = new Map<string, Move>();
  for (const [id, ev] of events)
    if (ev.t === "rules" && valid.has(id) && ev.by === founder && ev.members.includes(founder))
      moves.set(id, {
        id,
        ev,
        agreed: new Set([founder]),
        missing: [],
        witnessed: new Set(),
        inForce: false,
      });
  for (const [id, ev] of events)
    if (ev.t === "agree" && valid.has(id)) {
      const m = moves.get(ev.rules);
      if (m?.ev.members.includes(ev.by)) m.agreed.add(ev.by);
    }
  const list = [...moves.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const witnesses = readWitnesses(events, valid);
  for (const m of list) {
    m.missing = m.ev.members.filter((k) => !m.agreed.has(k));
    m.witnessed = new Set(m.ev.members.filter((k) => witnesses.get(m.id)?.has(k)));
    m.inForce = !m.missing.length && m.witnessed.size >= votesNeeded(m.ev.members.length);
  }
  return list;
}

/** Whether `later` stands for `earlier`, directly or through others. */
export function follows(moves: readonly Move[], later: Move, earlier: Move): boolean {
  const byId = new Map(moves.map((m) => [m.id, m]));
  // Ids are hashes: proposals cannot form a loop.
  for (let at = later.ev.replaces; at !== undefined; at = byId.get(at)?.ev.replaces)
    if (at === earlier.id) return true;
  return false;
}

const last = (all: readonly Move[], some: readonly Move[]): Move[] =>
  some.filter((m) => !some.some((x) => follows(all, x, m)));

/** What this device holds under the first rules, for {@link chooseMove}. */
export interface FirstRules {
  members: readonly string[];
}

export interface Choice {
  /** The move to follow (undefined: the first rules). */
  follow?: string;
  /** A move in force is there, and this device cannot tell if it is right. */
  doubt: boolean;
}

export function chooseMove(o: {
  moves: readonly Move[];
  founder: string;
  me: string;
  /** What the invitation said, or what this device followed when it became a member ("": none). */
  pin: string | undefined;
  /** Whether this device was a member before it heard of the move. */
  wasMember: (id: string) => boolean;
  /** Who is in under the first rules, from what does not say it came after a move. */
  first: () => FirstRules;
}): Choice {
  const done = o.moves.filter((m) => m.inForce);
  if (done.length === 0) return { doubt: !!o.pin };
  // What this device agreed to. It never agrees to a second one that does not replace the first,
  // so there is one last.
  const mine = last(
    o.moves,
    done.filter((m) => m.agreed.has(o.me)),
  );
  if (mine[0]) return { follow: mine[0].id, doubt: false };
  if (o.pin !== undefined) {
    if (o.pin === "") return { doubt: false };
    return done.some((m) => m.id === o.pin) ? { follow: o.pin, doubt: false } : { doubt: true };
  }
  const { members } = o.first();
  const isIn = members.includes(o.founder);
  if (members.includes(o.me) && !isIn) return { doubt: false };
  // One that replaced another counts for it only if most of those in the other took it too.
  const left = done.filter(
    (m) =>
      !done.some(
        (x) =>
          follows(o.moves, x, m) &&
          m.ev.members.filter((k) => x.agreed.has(k)).length * 2 > m.ev.members.length,
      ),
  );
  const only = left[0];
  if (left.length !== 1 || !only || !isIn) return { doubt: true };
  const known = members.filter((k) => k !== o.me);
  const covers = known.filter((k) => only.agreed.has(k)).length * 2 > known.length;
  if (!covers || (members.includes(o.me) && o.wasMember(only.id))) return { doubt: true };
  return { follow: only.id, doubt: false };
}
