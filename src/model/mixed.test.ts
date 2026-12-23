/**
 * Groups whose devices do not all run the same app: the published one (its real code, in
 * test/old) next to this one. And what an excluded founder can do with an older group.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { excluded, Group, idle, names, titles } from "../../test/devices";
import { createRules } from "./author";
import { inviteFragment, parseInvite } from "./codes";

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

describe("a founder excluded from an older group", () => {
  /** ada founded it; bob, carol and dan excluded her. */
  async function withoutAda() {
    const g = await found("ada", { rules: 1 });
    for (const n of ["bob", "carol", "dan"]) await g.join(n, ["ada"]);
    await g.exclude("ada", ["bob", "carol", "dan"]);
    await g.settle();
    everyone(g, "bob", "carol", "dan");
    return g;
  }

  for (const alone of [true, false])
    for (const dated of ["before everyone joined", "now"])
      test(`cannot take it with a move ${dated}, naming ${alone ? "only herself" : "everyone"}`, async () => {
        const g = await withoutAda();
        const ada = g.d("ada").s;
        const list = alone ? ["ada"] : ["ada", "bob", "carol", "dan"];
        const at = dated === "now" ? Date.now() : (ada.view.value?.genesis?.ts as number) + 1;
        const keys = list.map((n) => g.d(n).s.me.card.key);
        await ada.publish(createRules(ada.g, ada.me, keys, [], at));
        await g.settle();
        for (const n of ["bob", "carol", "dan"]) {
          expect(g.d(n).s.view.value?.rules).toBe(1);
          expect(excluded(g.d(n))).toBe("ada");
          await g.write(n, `from ${n}`);
        }
        everyone(g, "bob", "carol", "dan");
        await g.settle();
        expect(titles(g.d("ada"))).toEqual([]);
        // Nor once the device forgot everything but what it stores.
        await g.restart("bob", "new");
        await idle(g.d("bob"));
        expect(names(g.d("bob"))).toBe("bob,carol,dan");
      });
});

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

test("invitations carry the list of members only where a group moved", async () => {
  const g = await found("ada");
  const plain = g.d("ada").s.invitation();
  expect(plain.rules).toBeUndefined();
  for (const rules of [undefined, "", "00112233445566778899aabbccddeeff"]) {
    const inv = { ...plain, ...(rules === undefined ? {} : { rules }) };
    expect(parseInvite(`https://x/#${inviteFragment(inv)}`)).toEqual(inv);
  }
});
