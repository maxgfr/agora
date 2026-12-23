/**
 * What someone is typing (a new poll, an action, a group), kept while its form goes away: another
 * tab of the app, a session that restarts when the phone wakes up, a tab that takes over from
 * another one and reloads. In memory, and in this tab's sessionStorage so that a reload keeps it
 * too, except when the device lock is on: nothing readable is written then.
 *
 * What someone picked in a poll and did not send yet is only ever in memory.
 */

/** With the app's own prefix, like every key it writes (see OWN_PREFIX in ./settings.ts). */
export const DRAFTS_KEY = "agora.drafts";

/** Whether `v` can stand where `model` does: any page of the origin can write to this storage. */
export function sameShape(v: unknown, model: unknown): boolean {
  if (Array.isArray(model))
    return Array.isArray(v) && v.every((x) => model.length === 0 || sameShape(x, model[0]));
  if (typeof model === "object" && model !== null) {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
    return Object.entries(model).every(([k, m]) => sameShape((v as Record<string, unknown>)[k], m));
  }
  return typeof v === typeof model;
}

export class Drafts {
  private readonly held = new Map<string, { value: unknown; written: boolean }>();
  private read = false;

  constructor(
    private readonly storage: () => Storage | null,
    /** False while the device lock is on. */
    private readonly mayWrite: () => boolean,
  ) {}

  get<T>(key: string, initial: T): T {
    this.load();
    const d = this.held.get(key);
    return d && sameShape(d.value, initial) ? (d.value as T) : initial;
  }

  /** `written`: false for what must stay in memory. */
  set(key: string, value: unknown, written = true): void {
    this.load();
    this.held.set(key, { value, written });
    if (written) this.write();
  }

  drop(key: string): void {
    this.load();
    if (this.held.delete(key)) this.write();
  }

  /** Writes again what may be written: nothing, once the lock is on. */
  write(): void {
    try {
      const out = [...this.held].filter(([, d]) => d.written).map(([k, d]) => [k, d.value]);
      if (out.length && this.mayWrite())
        this.storage()?.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(out)));
      else this.storage()?.removeItem(DRAFTS_KEY);
    } catch {
      // no storage, or full: kept in memory
    }
  }

  private load(): void {
    if (this.read) return;
    this.read = true;
    try {
      const saved: unknown = JSON.parse(this.storage()?.getItem(DRAFTS_KEY) ?? "{}");
      if (typeof saved !== "object" || saved === null) return;
      for (const [k, value] of Object.entries(saved)) this.held.set(k, { value, written: true });
    } catch {
      // nothing readable: start empty
    }
  }
}
