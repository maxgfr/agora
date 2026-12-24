import { expect, test } from "bun:test";
import { IDB_TIMEOUT_MS, IdbStore, withTimeout } from "./store";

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
      put: (v: { id: string }) => written.push(v.id),
      index: () => ({
        getAllKeys: () => {
          const r = { result: [] } as unknown as IDBRequest;
          queueMicrotask(() => r.onsuccess?.(new Event("success")));
          return r;
        },
      }),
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
    const tx = { abort: () => aborted++, objectStore: () => ({ put: () => {} }) };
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
