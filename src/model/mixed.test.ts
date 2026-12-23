/**
 * Groups whose devices do not all run the same app: the published one (its real code, in
 * test/old) next to this one.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Group, idle, names } from "../../test/devices";

setDefaultTimeout(30_000);

let group: Group | undefined;
afterEach(() => group?.close());
const found = async (...o: Parameters<typeof Group.found>) => {
  group = await Group.found(...o);
  return group;
};
const everyone = (g: Group, ...who: string[]) => {
  for (const n of who) expect([n, names(g.d(n))]).toEqual([n, [...who].sort().join()]);
};

describe("what the published app stored", () => {
  test("a device that opened a new group with it joins once updated", async () => {
    const g = await found("ada");
    await g.join("bob", ["ada"]);
    await g.add("zoe", "old");
    await g.sync();
    await g.join("carol", ["ada"]);
    // It cannot read the group, and it wrote down that the vouches in it are not good.
    expect(g.d("zoe").s.view.value?.genesis).toBeUndefined();
    expect((await g.d("zoe").store.verdicts(g.d("zoe").s.record.id)).some(([, ok]) => !ok)).toBe(
      true,
    );
    const zoe = await g.restart("zoe", "new");
    await g.sync();
    expect(names(zoe)).toBe("ada,bob,carol");
    await g.d("ada").s.vouch(zoe.s.me.card);
    await g.settle();
    everyone(g, "ada", "bob", "carol", "zoe");
  });

  test("nor does it keep what the published app wrongly found good", async () => {
    const g = await found("ada");
    await g.add("zoe", "old");
    await g.sync();
    const [genesis] = [...(g.d("ada").s as unknown as { events: Map<string, unknown> }).events];
    // Whatever an older version wrote, for any event: checked again.
    const id = genesis?.[0] as string;
    await g.d("zoe").store.setVerdict(g.d("zoe").s.record.id, id, false);
    const zoe = await g.restart("zoe", "new");
    await idle(zoe);
    expect(names(zoe)).toBe("ada");
  });
});
