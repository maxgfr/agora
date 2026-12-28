/** A kept group (./kept.ts) as it comes back from a storage: checked, and merged with the one here. */
import { boxOpen, boxSeal, groupKeys } from "../crypto/seal";
import { fromB64u, toB64u, toHex } from "../lib/bytes";
import { type KeptRecord, keptOf, OWN, same } from "./kept";
import type { GroupRecord } from "./session";

const isText = (v: unknown): v is string => typeof v === "string" && v.length < 100_000;
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isListOf = (v: unknown, fits: (item: Record<string, unknown>) => boolean): boolean =>
  Array.isArray(v) && v.every((i) => typeof i === "object" && i !== null && fits(i));

/**
 * How long an admission made on another device is left to it: two of them, at two times, would say
 * more of when the ticket was signed.
 */
const ADMIT_GRACE_MS = 10 * 60_000;

const sameMember = (a: KeptRecord, b: KeptRecord): boolean => a.seed === b.seed && a.box === b.box;

/** The record as this device holds it, once `kept` came: what is its own stays, for the same member. */
export function withOwn(kept: KeptRecord, mine: GroupRecord | undefined): GroupRecord {
  const next: Record<string, unknown> = { ...kept };
  const ours = mine && sameMember(mine, kept) ? mine : undefined;
  for (const field of OWN) {
    delete next[field];
    if (ours?.[field] !== undefined) next[field] = ours[field];
  }
  next.name = mine?.name ?? "";
  // What the former member never got out stays here: it is neither sent, nor told to peers.
  const dropped = [...(mine?.dropped ?? []), ...(ours ? [] : (mine?.unsent ?? []))];
  if (dropped.length) next.dropped = dropped;
  const { organizer, pendingAdmit } = kept;
  if (organizer) {
    const served = new Map(mine?.organizer?.map((o) => [o.secret, o.served]));
    next.organizer = organizer.map((o) => ({ ...o, served: served.get(o.secret) ?? 0 }));
  }
  // From now at least: a backup may be put back long after what it says was published.
  if (pendingAdmit && pendingAdmit.event !== ours?.pendingAdmit?.event)
    next.admitAfter = Math.max(pendingAdmit.at, Date.now()) + ADMIT_GRACE_MS;
  // None on its way: it only says that this device may have the group's history to come.
  else if (!ours || (!pendingAdmit && ours.admitAfter)) next.admitAfter = 1;
  return next as unknown as GroupRecord;
}

/** Each field, and whether a group can do without it. */
const FIELDS: Record<keyof KeptRecord, { needed?: true; fits(v: unknown): boolean }> = {
  id: { needed: true, fits: isText },
  secret: { needed: true, fits: isText },
  genesisId: { needed: true, fits: isText },
  seed: { needed: true, fits: isText },
  box: { needed: true, fits: isText },
  boxKey: { needed: true, fits: isText },
  joinedAt: { needed: true, fits: isCount },
  memberName: { fits: isText },
  organizer: { fits: (v) => isListOf(v, (o) => isText(o.secret)) },
  passwords: {
    fits: (v) => isListOf(v, (p) => isText(p.batch) && isTexts(p.codes) && isCount(p.at)),
  },
  pendingAdmit: { fits: (v) => isListOf([v], (x) => isCount(x.at) && isText(x.event)) },
  rules: { fits: isText },
  heard: { fits: isTexts },
};

/**
 * The record a storage gave for group `id`, or null for what would keep the app from opening: a
 * session reads these keys as soon as it starts. Fields of a later version are kept.
 */
export function readKept(id: string, value: unknown): KeptRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  for (const [field, { needed, fits }] of Object.entries(FIELDS))
    if (record[field] === undefined ? needed : !fits(record[field])) return null;
  const { secret, seed, box, boxKey } = record as unknown as KeptRecord;
  try {
    if (record.id !== id || toHex(groupKeys(fromB64u(secret)).groupId) !== id) return null;
    if (fromB64u(seed).length !== 32) return null;
    // The two halves of the box key belong together, or no group key would ever open here.
    const context = fromB64u(id);
    const sealed = boxSeal(fromB64u(boxKey), context, context);
    if (!boxOpen(fromB64u(box), sealed, context) || toB64u(fromB64u(boxKey)) !== boxKey)
      return null;
  } catch {
    return null;
  }
  return keptOf(record as unknown as GroupRecord);
}

/** What either side added since `base`, without what either took away. */
function joined<T>(
  base: readonly T[] = [],
  mine: readonly T[] = [],
  theirs: readonly T[] = [],
  key: (item: T) => string = String,
): T[] | undefined {
  const [b, m, t] = [base, mine, theirs].map((list) => new Map(list.map((i) => [key(i), i])));
  const out: T[] = [];
  for (const k of new Set([...(m as Map<string, T>).keys(), ...(t as Map<string, T>).keys()])) {
    const [was, own, other] = [b?.get(k), m?.get(k), t?.get(k)];
    if ((own !== undefined && other !== undefined) || was === undefined)
      out.push((own ?? other) as T);
  }
  return out.length ? out : undefined;
}

/**
 * A group changed on two devices. Undefined when they are two members of it (joined on each before
 * they were linked): one is then kept, and the other set aside, for the user to put back.
 */
export function mergeKept(
  last: KeptRecord | undefined,
  mine: KeptRecord,
  theirs: KeptRecord,
): KeptRecord | undefined {
  if (!sameMember(mine, theirs)) return undefined;
  // Another member's, before both devices took this one: it says nothing of what changed since.
  const base = last && sameMember(last, mine) ? last : undefined;
  const merged: Record<string, unknown> = {};
  const [b, m, t] = [base, mine, theirs] as unknown as Record<string, unknown>[];
  for (const field of new Set([...Object.keys(m ?? {}), ...Object.keys(t ?? {})])) {
    const [was, own, other] = [b?.[field], m?.[field], t?.[field]];
    // Changed on one side only: as it is there. On both, or without a common version: the storage's.
    if (base && same(other, was)) merged[field] = own;
    else merged[field] = other ?? (base ? undefined : own);
  }
  // Heard of before we asked to join, on either.
  merged.heard = joined([], mine.heard, theirs.heard);
  merged.passwords = joined(base?.passwords, mine.passwords, theirs.passwords, (p) => p.batch);
  merged.organizer = joined(base?.organizer, mine.organizer, theirs.organizer, (o) => o.secret);
  return keptOf(merged as unknown as GroupRecord);
}
