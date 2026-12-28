import { expect, test } from "bun:test";
import { IDB_TIMEOUT_MS, IdbStore, withTimeout } from "./store";

/** A request of the database, which bun has not, answered in the same turn. */
const answer = (result: unknown): IDBRequest => {
  const r = { result } as unknown as IDBRequest;
  queueMicrotask(() => r.onsuccess?.(new Event("success")));
  return r;
};
/** What the store finds of the profile. */
const profile = { get: () => answer(new Uint8Array([1])) };

test("a storage call that never answers fails after its deadline instead of hanging", async () => {
  const never = new Promise<number>(() => {});
  const started = Date.now();
  await expect(withTimeout(never, 50, "read")).rejects.toThrow("read: storage did not answer");
  expect(Date.now() - started).toBeLessThan(500);
  await expect(withTimeout(Promise.resolve(7), 50, "read")).resolves.toBe(7);
  await expect(withTimeout(Promise.reject(new Error("boom")), 50, "read")).rejects.toThrow("boom");
});

test("events a write lost are written by the next one, unless their group was left", async () => {
  const store = new IdbStore();
  let errors = 0;
  store.onError = () => errors++;
  const written: string[] = [];
  let fail = true;
  // The database itself, which bun has not: what one transaction puts in it.
  (store as unknown as { run: unknown }).run = async (
    _stores: unknown,
    _mode: unknown,
    fn: (tx: unknown) => Promise<unknown>,
  ) => {
    if (fail) throw new Error("write: storage did not answer");
    const table = {
      ...profile,
      put: (v: { id: string }) => written.push(v.id),
      index: () => ({ getAllKeys: () => answer([]) }),
    };
    return fn({ objectStore: () => table });
  };
  await store.addWire("g", "vote", "…");
  await store.addWire("left", "other", "…");
  await store.flush();
  expect(errors).toBe(1);
  expect(written).toEqual([]);
  await store.forget("left").catch(() => {});
  fail = false;
  await store.addWire("g", "later", "…");
  await store.flush();
  expect(written).toEqual(["vote", "later"]);
});

test(
  "a write that took too long is called off, not made later",
  async () => {
    let aborted = 0;
    const tx = { abort: () => aborted++, objectStore: () => ({ put: () => ({}) }) };
    const g = globalThis as { indexedDB?: unknown };
    const had = g.indexedDB;
    g.indexedDB = {
      open: () => {
        const r = { result: { transaction: () => tx } } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => r.onsuccess?.(new Event("success")));
        return r;
      },
    };
    try {
      await expect(new IdbStore().saveProfile(new Uint8Array([1]))).rejects.toThrow(
        "save: storage did not answer",
      );
      expect(aborted).toBe(1);
    } finally {
      g.indexedDB = had;
    }
  },
  IDB_TIMEOUT_MS + 5000,
);

test("the last word is asked for once the write can be made, and before it is kept", async () => {
  const puts: unknown[] = [];
  let may = true;
  let slow = false;
  const store = new IdbStore();
  (store as unknown as { run: unknown }).run = async (
    _stores: unknown,
    _mode: unknown,
    fn: (tx: unknown) => Promise<unknown>,
  ) => {
    if (!slow) may = false; // another tab takes over while the database opens
    return fn({
      objectStore: () => ({
        clear: () => puts.push("cleared"),
        put: (v: unknown) => {
          puts.push(v);
          may = false; // or while it writes
          return answer("me");
        },
      }),
    });
  };
  const blob = new Uint8Array([1]);
  await expect(store.saveProfile(blob, () => may)).rejects.toThrow("called off");
  await expect(store.wipe(() => may)).rejects.toThrow("called off");
  expect(puts).toEqual([]);
  [slow, may] = [true, true];
  await expect(store.saveProfile(blob, () => may)).rejects.toThrow("called off"); // so undone
  expect(puts).toEqual([blob]);
});

test("without a profile no event is written: they wait for it, or go with the tab", async () => {
  const store = new IdbStore();
  const written: string[] = [];
  let there: unknown;
  (store as unknown as { run: unknown }).run = async (
    _stores: unknown,
    _mode: unknown,
    fn: (tx: unknown) => Promise<unknown>,
  ) =>
    fn({
      objectStore: () => ({
        get: () => answer(there),
        put: (v: { id: string }) => written.push(v.id),
      }),
    });
  // A group's first event, before the group is saved.
  await store.addWire("g", "first", "…");
  await store.flush();
  expect(written).toEqual([]);
  there = new Uint8Array([1]);
  await store.flush();
  expect(written.splice(0)).toEqual(["first"]);
  // Another tab took over, and erased it all.
  await store.addWire("g", "old", "…");
  there = undefined;
  await store.end();
  there = new Uint8Array([1]);
  await store.flush();
  expect(written).toEqual([]);
});

test("a session that starts after a lost write finds it, and a tab that lost its place writes no more", async () => {
  const store = new IdbStore();
  let fail = true;
  let writing: Promise<void> | undefined;
  const written: string[] = [];
  (store as unknown as { run: unknown }).run = async (
    _stores: unknown,
    mode: string,
    fn: (tx: unknown) => Promise<unknown>,
  ) => {
    if (mode === "readonly") return [{ wire: "stored" }];
    if (fail) throw new Error("full");
    await writing;
    return fn({
      objectStore: () => ({ ...profile, put: (v: { id: string }) => written.push(v.id) }),
    });
  };
  await store.addWire("g", "vote", "lost");
  await store.addWire("other", "x", "not ours");
  await store.setVerdict("g", "vote", true);
  await store.flush();
  expect(await store.wires("g")).toEqual(["stored", "lost"]);
  // Nor is it missed while it is being written again.
  fail = false;
  let go = () => {};
  writing = new Promise((resolve) => {
    go = resolve;
  });
  const flushing = store.flush();
  const reading = store.wires("g");
  go();
  expect(await reading).toEqual(["stored", "lost"]);
  await flushing;
  expect(await store.wires("g")).toEqual(["stored"]);
  expect(written.splice(0)).toEqual(["vote", "x", "vote"]);
  await store.end();
  await store.addWire("g", "late", "…");
  await store.flush();
  expect(written).toEqual([]);
});

test("an erasure the browser refuses erases nothing, and nothing is written after one that is done", async () => {
  const store = new IdbStore();
  const calls: string[] = [];
  let refuse = true;
  const inside = store as unknown as { run: unknown };
  inside.run = async (
    _stores: unknown,
    _mode: unknown,
    fn: (tx: unknown) => Promise<unknown>,
    what: string,
  ) => {
    if (what === "wipe" && refuse) throw new Error("refused");
    const table = (name: string) => ({
      ...profile,
      clear: () => calls.push(`clear ${name}`),
      put: (v: { id: string }) => calls.push(`put ${v.id}`),
    });
    return fn({ objectStore: table });
  };
  await store.addWire("g", "one", "…");
  await expect(store.wipe()).rejects.toThrow("refused");
  await store.flush();
  expect(calls).toEqual(["put one"]);
  refuse = false;
  await store.addWire("g", "two", "…");
  await store.wipe();
  await store.addWire("g", "three", "…");
  await store.flush();
  expect(calls.slice(1)).toEqual(["clear profile", "clear wires", "clear verdicts"]);
});
