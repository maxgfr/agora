/**
 * What a device keeps: its profile (groups joined, member seeds, organizer
 * keys: one opaque blob, locked by the vault when a passphrase is set), and
 * per group the sealed events seen and the verdicts of their signatures.
 * Sealed events are kept as they travel (ciphertext), so the store holds
 * nothing readable beyond the profile.
 */

export interface Store {
  loadProfile(): Promise<Uint8Array | null>;
  /** Rejects, with nothing written, if `may` says no by the time it can be. */
  saveProfile(blob: Uint8Array, may?: () => boolean): Promise<void>;
  wires(group: string): Promise<string[]>;
  /** `now`: what was made here, which nobody else has yet, is not grouped with later writes. */
  addWire(group: string, id: string, wire: string, now?: boolean): Promise<void>;
  /** Verdicts written in `format` (./verify.ts); versions before the first `format` gave none. */
  verdicts(group: string, format?: number): Promise<[string, boolean][]>;
  setVerdict(group: string, id: string, ok: boolean, format?: number): Promise<void>;
  forget(group: string): Promise<void>;
  /** As for `saveProfile`. */
  wipe(may?: () => boolean): Promise<void>;
}

export class MemoryStore implements Store {
  profile: Uint8Array | null = null;
  readonly groups = new Map<
    string,
    { wires: Map<string, string>; verdicts: Map<string, { ok: boolean; v?: number | undefined }> }
  >();

  private group(g: string) {
    let s = this.groups.get(g);
    if (!s) {
      s = { wires: new Map(), verdicts: new Map() };
      this.groups.set(g, s);
    }
    return s;
  }

  async loadProfile() {
    return this.profile;
  }
  async saveProfile(blob: Uint8Array) {
    this.profile = blob;
  }
  async wires(g: string) {
    return [...this.group(g).wires.values()];
  }
  async addWire(g: string, id: string, wire: string) {
    this.group(g).wires.set(id, wire);
  }
  async verdicts(g: string, format?: number) {
    return [...this.group(g).verdicts]
      .filter(([, r]) => format === undefined || r.v === format)
      .map(([id, r]) => [id, r.ok] as [string, boolean]);
  }
  async setVerdict(g: string, id: string, ok: boolean, format?: number) {
    this.group(g).verdicts.set(id, { ok, v: format });
  }
  async forget(g: string) {
    this.groups.delete(g);
  }
  async wipe() {
    this.profile = null;
    this.groups.clear();
  }
}

const DB = "agora";
const VERSION = 1;
/** Longest an IndexedDB call may take before it counts as failed (Safari can hang one forever). */
export const IDB_TIMEOUT_MS = 5000;
/** Writes of sealed events and verdicts are grouped into one transaction this often. */
const FLUSH_MS = 150;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
  });
}

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what}: storage did not answer`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * IndexedDB, defensively: every call has a deadline (a hung request fails instead of freezing
 * what waits on it), a connection the browser closed (Safari does, after the page sat in the
 * background) is reopened, and event and verdict writes are batched into one transaction.
 */
export class IdbStore implements Store {
  private db: Promise<IDBDatabase> | null = null;
  private queue: { store: "wires" | "verdicts"; value: Record<string, unknown> }[] = [];
  private flushing: ReturnType<typeof setTimeout> | undefined;
  private ended = false;
  /** Called when a write fails (the screen shows that storage failed). */
  onError?: (err: unknown) => void;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(DB, VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore("profile");
        db.createObjectStore("wires", { keyPath: ["g", "id"] }).createIndex("g", "g");
        db.createObjectStore("verdicts", { keyPath: ["g", "id"] }).createIndex("g", "g");
      };
      r.onsuccess = () => {
        const db = r.result;
        // Closed under us (backgrounded tab, storage pressure, another tab's upgrade): reopen.
        db.onclose = () => {
          this.db = null;
        };
        db.onversionchange = () => {
          db.close();
          this.db = null;
        };
        resolve(db);
      };
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error("storage blocked by another tab"));
    }).catch((err) => {
      this.db = null;
      throw err;
    });
    return this.db;
  }

  /**
   * Runs `fn` in a transaction, with a deadline; retries once on a connection found closed. What is
   * reported as failed is called off: a slow write must not be made after all.
   */
  private async run<T>(
    stores: string | string[],
    mode: IDBTransactionMode,
    fn: (tx: IDBTransaction) => Promise<T>,
    what: string,
  ): Promise<T> {
    const attempt = async () => {
      let over = false;
      let tx: IDBTransaction | undefined;
      const work = async () => {
        const db = await this.open();
        if (over) throw new Error(`${what}: called off`);
        tx = db.transaction(stores, mode);
        const [result] = await Promise.all([fn(tx), done(tx)]);
        return result;
      };
      try {
        return await withTimeout(work(), IDB_TIMEOUT_MS, what);
      } catch (err) {
        over = true;
        try {
          tx?.abort();
        } catch {
          // it had ended already
        }
        throw err;
      }
    };
    try {
      return await attempt();
    } catch (err) {
      this.db = null;
      if (err instanceof DOMException && err.name === "InvalidStateError") return attempt();
      throw err;
    }
  }

  private enqueue(store: "wires" | "verdicts", value: Record<string, unknown>): void {
    if (this.ended) return;
    this.queue.push({ store, value });
    this.flushing ??= setTimeout(() => void this.flush(), FLUSH_MS);
  }

  /** Writes what is queued, in one transaction. */
  async flush(): Promise<void> {
    clearTimeout(this.flushing);
    this.flushing = undefined;
    // In the queue until it is written: relays are not asked again for what this device was sent.
    const batch = new Set(this.queue);
    if (batch.size === 0) return;
    try {
      await this.run(
        ["profile", "wires", "verdicts"],
        "readwrite",
        async (tx) => {
          // Erased from the tab that took over: nothing of it comes back.
          if (this.ended && !(await req(tx.objectStore("profile").get("me")))) return;
          for (const w of batch) tx.objectStore(w.store).put(w.value);
          // Now: the page may be going away, and would take an open transaction with it.
          tx.commit?.();
        },
        "write",
      );
      this.queue = this.queue.filter((w) => !batch.has(w));
    } catch (err) {
      this.onError?.(err);
    }
  }

  /** Another tab goes on from here, and may erase it: what is queued is written now or never. */
  async end(write = true): Promise<void> {
    this.ended = true;
    if (write) await this.flush();
    this.queue = [];
    clearTimeout(this.flushing);
  }

  async loadProfile() {
    const v = await this.run(
      "profile",
      "readonly",
      (tx) => req(tx.objectStore("profile").get("me")),
      "profile",
    );
    return v instanceof Uint8Array ? v : null;
  }
  async saveProfile(blob: Uint8Array, may = () => true) {
    await this.run(
      "profile",
      "readwrite",
      async (tx) => {
        if (may()) await req(tx.objectStore("profile").put(blob, "me"));
        // Once more before it is kept.
        if (!may()) throw new Error("save: called off");
      },
      "save",
    );
  }
  async wires(g: string) {
    // With what is not written yet: a session that starts now has it all the same.
    const queued = this.queue.filter((w) => w.store === "wires" && w.value.g === g);
    const rows = await this.run(
      "wires",
      "readonly",
      (tx) => req(tx.objectStore("wires").index("g").getAll(g)),
      "events",
    );
    return [...rows, ...queued.map((w) => w.value)].map((r) => (r as { wire: string }).wire);
  }
  async addWire(g: string, id: string, wire: string, now = false) {
    this.enqueue("wires", { g, id, wire });
    if (now) await this.flush();
  }
  async verdicts(g: string, format?: number) {
    const rows = await this.run(
      "verdicts",
      "readonly",
      (tx) => req(tx.objectStore("verdicts").index("g").getAll(g)),
      "verdicts",
    );
    return (rows as { id: string; ok: boolean; v?: number }[])
      .filter((r) => format === undefined || r.v === format)
      .map((r) => [r.id, r.ok] as [string, boolean]);
  }
  async setVerdict(g: string, id: string, ok: boolean, format?: number) {
    this.enqueue("verdicts", { g, id, ok, ...(format === undefined ? {} : { v: format }) });
  }
  async forget(g: string) {
    await this.flush();
    this.queue = this.queue.filter((w) => w.value.g !== g);
    await this.run(
      ["wires", "verdicts"],
      "readwrite",
      async (tx) => {
        for (const name of ["wires", "verdicts"]) {
          const store = tx.objectStore(name);
          const keys = await req(store.index("g").getAllKeys(g));
          for (const k of keys) store.delete(k);
        }
      },
      "forget",
    );
  }
  /** Rejects, with everything still there, if the browser would not erase it. Nothing is written after. */
  async wipe(may = () => true) {
    // Emptied, not deleted: that could come late, after another tab started afresh.
    const all = ["profile", "wires", "verdicts"];
    await this.run(
      all,
      "readwrite",
      async (tx) => {
        if (!may()) throw new Error("wipe: called off");
        for (const name of all) tx.objectStore(name).clear();
      },
      "wipe",
    );
    await this.end(false);
  }
}
