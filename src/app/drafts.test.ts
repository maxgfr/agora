import { expect, test } from "bun:test";
import { DRAFTS_KEY, Drafts, sameShape } from "./drafts";
import { OWN_PREFIX } from "./settings";

function storage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, v),
  };
}

test("a draft outlives its form, and a reload of the tab", () => {
  const s = storage();
  const before = new Drafts(
    () => s,
    () => true,
  );
  before.set("poll:1", { q: "Lunch?", options: ["Pizza", ""] });
  expect(before.get("poll:1", { q: "", options: [""] }).q).toBe("Lunch?");
  const after = new Drafts(
    () => s,
    () => true,
  );
  expect(after.get("poll:1", { q: "", options: [""] })).toEqual({
    q: "Lunch?",
    options: ["Pizza", ""],
  });
  after.drop("poll:1");
  expect(s.getItem(DRAFTS_KEY)).toBeNull();
  expect(DRAFTS_KEY.startsWith(OWN_PREFIX)).toBe(true);
});

test("a choice never sent, and any draft under the device lock, are not written", () => {
  const s = storage();
  let locked = false;
  const d = new Drafts(
    () => s,
    () => !locked,
  );
  d.set("choice:1", [0], false);
  expect(s.length).toBe(0);
  d.set("poll:1", { q: "Lunch?" });
  expect(s.getItem(DRAFTS_KEY)).toBe('{"poll:1":{"q":"Lunch?"}}');
  locked = true;
  d.write();
  expect(s.length).toBe(0);
  d.set("poll:1", { q: "Dinner?" });
  expect(s.length).toBe(0);
  expect(d.get("poll:1", { q: "" }).q).toBe("Dinner?");
});

test("anything else in the storage is ignored", () => {
  for (const raw of ["{", "null", "7", '{"poll:1":{"q":5}}', '{"poll:1":[]}']) {
    const s = storage();
    s.setItem(DRAFTS_KEY, raw);
    const d = new Drafts(
      () => s,
      () => true,
    );
    expect(d.get("poll:1", { q: "" })).toEqual({ q: "" });
  }
  expect(sameShape(["a", 1], [""])).toBe(false);
  // A storage that refuses keeps the draft in memory.
  const none = new Drafts(
    () => {
      throw new Error("denied");
    },
    () => true,
  );
  none.set("poll:1", { q: "Lunch?" });
  expect(none.get("poll:1", { q: "" }).q).toBe("Lunch?");
});
