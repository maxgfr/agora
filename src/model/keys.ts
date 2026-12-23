/**
 * Which keys the group may write with under the second rules.
 *
 * No date counts here. A key says who it was not for (`out`), so one made without knowing of an
 * exclusion shows it whatever it is dated, and an excluded member cannot pass a key of theirs for
 * one of before. A key is safe if a member vouches for it that way, naming everyone excluded, and
 * no member gave it to one of them. As soon as someone does, say an app that does not know the
 * second rules, the key is no longer safe and the group makes another.
 */
import type { KeyEvent } from "./events";

export interface KeyInput {
  /** Key events of anyone who is or was a member, with their ids. */
  events: readonly { id: string; ev: KeyEvent }[];
  /** Who is in, and who is out: ristretto key to card `box`. */
  members: ReadonlyMap<string, string>;
  out: ReadonlyMap<string, string>;
  /** Members an exclusion did not know of, with whom it excluded. */
  missed: ReadonlyMap<string, readonly string[]>;
}

export interface KeyState {
  /** Ids of the safe keys, the one to write with first. */
  safe: string[];
  /** Card `box` of those who were given the first of them, and whom it was not for. */
  covered: Set<string>;
  refused: Set<string>;
  /** Members who get no key until another member gives it to them. */
  late: Set<string>;
}

export function readKeys(o: KeyInput): KeyState {
  const list = o.events
    .filter(({ ev }) => o.members.has(ev.by))
    .sort((a, b) => a.ev.ts - b.ev.ts || (a.id < b.id ? -1 : 1))
    .map(({ ev }) => ev);
  const byKid = new Map<string, KeyEvent[]>();
  for (const ev of list) byKid.set(ev.kid, [...(byKid.get(ev.kid) ?? []), ev]);

  const outBy = new Map([...o.out].map(([key, box]) => [box, key]));
  const missed = new Map([...o.missed].map(([key, whom]) => [key, new Set(whom)]));
  /** Keys a member gave to someone they were made to leave out. */
  const leaked = new Map<string, Set<string>>();
  const spoilers = new Map<string, Set<string>>();
  for (const [kid, evs] of byKid)
    for (const ev of evs) {
      const whom = ev.boxes.flatMap((b) => outBy.get(b.to) ?? []);
      if (whom.length === 0) continue;
      spoilers.set(kid, (spoilers.get(kid) ?? new Set()).add(ev.by));
      // Everyone else says it was not for them: this member's app is out of date, or worse. The
      // next key does not go to them by itself, or it would go the same way.
      const others = evs.filter((x) => x.by !== ev.by);
      for (const key of whom) {
        if (others.length === 0 || !others.every((x) => x.out?.includes(key))) continue;
        leaked.set(ev.by, (leaked.get(ev.by) ?? new Set()).add(kid));
        missed.set(ev.by, (missed.get(ev.by) ?? new Set()).add(key));
      }
    }

  // Someone who is waiting is settled once a member who is not gave them a key made without the
  // people they missed.
  const late = new Set([...missed.keys()].filter((k) => o.members.has(k)));
  for (let grew = true; grew; ) {
    grew = false;
    for (const key of late) {
      const box = o.members.get(key);
      const given = list.filter(
        (ev) =>
          !late.has(ev.by) && !leaked.get(key)?.has(ev.kid) && ev.boxes.some((b) => b.to === box),
      );
      if (![...(missed.get(key) ?? [])].every((x) => given.some((ev) => ev.out?.includes(x))))
        continue;
      late.delete(key);
      grew = true;
    }
  }

  const gone = [...o.out.keys()];
  const spoiled = (kid: string, evs: readonly KeyEvent[]) =>
    [...(spoilers.get(kid) ?? [])].some(
      (by) =>
        // Whoever was not given a key cannot have passed it on: they only say so.
        !late.has(by) ||
        evs.some((x) => x.by !== by && x.boxes.some((b) => b.to === o.members.get(by))),
    );
  const safe = [...byKid]
    .filter(
      ([kid, evs]) =>
        evs.some((ev) => !late.has(ev.by) && ev.out && gone.every((k) => ev.out?.includes(k))) &&
        !spoiled(kid, evs),
    )
    // The date only settles which of several safe keys everyone takes.
    .map(([kid]) => kid)
    .reverse();
  const first = safe[0] === undefined ? [] : (byKid.get(safe[0]) as KeyEvent[]);
  return {
    safe,
    covered: new Set(first.flatMap((ev) => ev.boxes.map((b) => b.to))),
    refused: new Set(first.flatMap((ev) => ev.out ?? [])),
    late,
  };
}
