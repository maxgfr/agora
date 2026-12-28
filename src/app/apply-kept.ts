/** What another device changed, put in the profile. Loaded with the sync (./sync.ts), which alone needs it. */
import { type KeptRecord, keptOf, same } from "../model/kept";
import { withOwn } from "../model/kept-merge";
import {
  forgetGroup,
  go,
  groups,
  holding,
  replacing,
  route,
  saved,
  sessions,
  sessionsVersion,
  settled,
  startSession,
  store,
  takenOver,
  written,
} from "./state";

/**
 * Puts groups in the profile as another device left them (null: it left the group). False, and
 * nothing changed, when one is no longer as in `expected`; rejects, with nothing changed either, when
 * it cannot be saved, or was called off first. Their sessions start again.
 */
export async function applyKept(
  next: ReadonlyMap<string, KeptRecord | null>,
  expected: ReadonlyMap<string, KeptRecord>,
  signal?: AbortSignal,
): Promise<boolean> {
  // What is left of a group that was here once, a vote of another member say, is not this one's.
  for (const [id, kept] of next)
    if (kept && !groups.value.some((g) => g.id === id)) await store.forget(id);
  await settled(); // what was changed meanwhile
  const before = groups.value;
  const held = new Map(before.map((g) => [g.id, g]));
  for (const id of next.keys()) {
    const mine = held.get(id);
    if (!same(mine ? keptOf(mine) : null, expected.get(id) ?? null)) return false;
  }
  if (next.size === 0) return true;
  // From here to the save, nothing waits: a session that changes its record does it before or after.
  for (const [id, kept] of next) {
    replacing.add(id);
    sessions.get(id)?.close();
    sessions.delete(id);
    if (kept) held.set(id, withOwn(kept, held.get(id)));
    else held.delete(id);
  }
  groups.value = [...held.values()];
  sessionsVersion.value++;
  const restart = async () => {
    // What the old sessions queued is written before the new ones read it back.
    await written();
    for (const id of next.keys()) {
      replacing.delete(id);
      const rec = groups.value.find((g) => g.id === id);
      if (rec && holding()) void startSession(rec);
    }
  };
  // As they were, but for groups made or left meanwhile.
  const undo = () => {
    const now = new Map(groups.value.map((g) => [g.id, g]));
    for (const [id, kept] of next) {
      const mine = before.find((g) => g.id === id);
      if (!mine) now.delete(id);
      else if (!kept || now.has(id)) now.set(id, mine);
    }
    groups.value = [...now.values()];
  };
  try {
    await saved(undo, signal);
  } finally {
    await restart();
  }
  // Written, and another tab goes on from it.
  if (takenOver()) return true;
  for (const [id, kept] of next) if (!kept) await forgetGroup(id);
  if (route.value.name === "group" && next.get(route.value.id) === null)
    go({ name: "home" }, { replace: true });
  // The keys may exist nowhere else on this device: ask the browser not to clear them.
  void navigator.storage?.persist?.().catch(() => {});
  return true;
}
