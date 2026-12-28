/**
 * What of a group may leave this device, on a storage of the user's own (../app/sync.ts): its secret,
 * our keys in it, and what an organizer made. What says which anonymous events are ours never does
 * (`unsent`: a vote not taken by a relay yet), nor what is about this device: what it knows of the
 * relays, the ticket it asked for, how many it signed, whom it asked to vouch or set aside. Nor the
 * group's name: its events give it, and hearing them is no change of the user's.
 */
import type { GroupRecord } from "./session";

export const OWN = [
  "name",
  "syncedAt",
  "unsent",
  "unsentNamed",
  "dropped",
  "ticket",
  "admitAfter",
  "asked",
  "dismissed",
] as const;
export type KeptRecord = Omit<GroupRecord, (typeof OWN)[number] | "organizer"> & {
  organizer?: { secret: string }[];
};

export function keptOf(record: GroupRecord): KeptRecord {
  const kept = JSON.parse(JSON.stringify(record)) as GroupRecord;
  for (const field of OWN) delete kept[field];
  if (!kept.organizer) return kept;
  return { ...kept, organizer: kept.organizer.map(({ served: _, ...key }) => key) };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]);
}

/** Two JSON values say the same, whatever the order of their fields. */
export const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
