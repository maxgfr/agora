/**
 * Groups whose devices do not all run the same app: the published one (its real code, in
 * test/old) next to this one. And what an excluded founder can do with an older group.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { claim, excluded, Group, give, idle, names, titles } from "../../test/devices";
import { randomBytes } from "../lib/bytes";
import { createAgree, createKeyEvents, createRules } from "./author";
import { inviteFragment, parseInvite } from "./codes";
import { eventId } from "./events";
import { joinRecord } from "./session";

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
        // Her modified app also says that everyone took it.
        await claim(g.d("ada"), await ada.publish(createRules(ada.g, ada.me, keys, [], at)));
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

describe("one member never updated", () => {
  test("is not left behind, and hands no key to someone excluded", async () => {
    const g = await found("ada", { app: "old", rules: 1 });
    for (const n of ["bob", "carol", "dan", "eve"]) await g.join(n, ["ada"], "old");
    await g.write("ada", "before");
    for (const n of ["ada", "carol", "dan", "eve"]) await g.restart(n, "new");
    await g.d("ada").s.moveToSecondRules();
    await g.settle();
    // Bob's app cannot follow: nobody goes without it. Had they, it would not know gay, let in since,
    // nor count a motion she votes on, and would take dan for a member who lacks the new key.
    await g.join("gay", ["carol"]);
    await g.exclude("dan", ["ada", "carol", "eve", "gay"]);
    await g.settle();
    const rest = ["ada", "bob", "carol", "eve", "gay"];
    everyone(g, ...rest);
    for (const n of rest) await g.write(n, `after, ${n}`);
    await g.settle();
    const after = rest.map((n) => `after, ${n}`).sort();
    expect(titles(g.d("dan"))).toEqual(["before"]);
    for (const n of rest) expect(titles(g.d(n)).sort()).toEqual([...after, "before"]);
    // Once updated, the group moves, without dan.
    await g.restart("bob", "new");
    await g.settle();
    for (const n of rest) expect(g.d(n).s.view.value?.rules).toBe(2);
    await g.write("bob", "moved");
    await g.settle();
    expect(titles(g.d("ada"))).toContain("moved");
    expect(titles(g.d("dan"))).toEqual(["before"]);
    everyone(g, ...rest);
  });
});

/** A group made by the published app, all its devices updated, then moved by its founder. */
async function moved(...rest: string[]) {
  const g = await found("ada", { app: "old", rules: 1 });
  for (const n of rest) await g.join(n, ["ada"], "old");
  await g.write("ada", "before");
  for (const n of ["ada", ...rest]) await g.restart(n, "new");
  await g.d("ada").s.moveToSecondRules();
  await g.settle();
  for (const d of g.all) expect([d.name, d.s.view.value?.rules]).toEqual([d.name, 2]);
  everyone(g, "ada", ...rest);
  return g;
}

describe("a moved group", () => {
  test("keeps what it held, lets people in, and excludes two at once", async () => {
    const g = await moved("bob", "carol", "dan", "eve", "fay");
    for (const d of g.all) expect(titles(d)).toEqual(["before"]);
    await g.join("gay", ["bob"]);
    everyone(g, "ada", "bob", "carol", "dan", "eve", "fay", "gay");
    const yes = ["ada", "bob", "carol", "gay"];
    await g.motion("ada", "dan", yes);
    await g.motion("bob", "eve", [...yes, "dan"]);
    g.clock.pass(61_000);
    // At once, before any device made a new key by itself.
    await g.write("bob", "secret");
    await g.settle();
    everyone(g, "ada", "bob", "carol", "fay", "gay");
    for (const n of ["ada", "carol", "fay", "gay"]) expect(titles(g.d(n))).toContain("secret");
    for (const n of ["dan", "eve"]) expect(titles(g.d(n))).toEqual(["before"]);
  });

  test("takes effect again on devices that followed it before anyone had to witness it", async () => {
    const g = await found("ada", { rules: 1 });
    await g.join("bob", ["ada"]);
    await g.d("ada").s.moveToSecondRules();
    await g.sync();
    await g.d("bob").s.maintain();
    await g.sync();
    // Everyone agreed: that version followed the move from here, and wrote it down.
    const id = g.d("ada").s.pendingMove.value?.id as string;
    expect(g.d("ada").s.pendingMove.value?.missing).toEqual([]);
    for (const n of ["ada", "bob"]) {
      g.d(n).s.record.rules = id;
      await idle(await g.restart(n, "new"));
      expect(g.d(n).s.doubt.value).toBe(true);
    }
    await g.settle();
    for (const n of ["ada", "bob"]) {
      expect(g.d(n).s.doubt.value).toBe(false);
      expect(g.d(n).s.view.value?.rulesId).toBe(id);
    }
    await g.join("carol", ["ada", "bob"]);
    everyone(g, "ada", "bob", "carol");
  });

  test("waits for a device that is offline, and is the same for it when it comes back", async () => {
    const g = await found("ada", { app: "old", rules: 1 });
    for (const n of ["bob", "carol", "dan"]) await g.join(n, ["ada"], "old");
    for (const n of ["ada", "bob", "carol", "dan"]) await g.restart(n, "new");
    const online = g.all.filter((d) => d.name !== "dan");
    await g.d("ada").s.moveToSecondRules();
    await g.settle(online);
    expect(g.d("ada").s.view.value?.rules).toBe(1);
    expect(g.d("ada").s.pendingMove.value?.missing).toEqual([g.d("dan").s.me.card.key]);
    // Dan comes back for a moment: that is all it takes. Then he misses the rest of it.
    await g.sync();
    await g.d("dan").s.maintain();
    await g.sync();
    for (const n of ["ada", "bob", "carol"]) {
      await g.d(n).s.maintain();
      await g.sync();
    }
    expect(g.d("dan").s.view.value?.rules).toBe(2);
    const eve = await g.add("eve");
    const now = g.all.filter((d) => d.name !== "dan");
    await g.sync(now);
    await g.d("bob").s.vouch(eve.s.me.card);
    await g.settle(now);
    await g.settle();
    everyone(g, "ada", "bob", "carol", "dan", "eve");
  });

  test("is proposed again when the members changed in the meantime", async () => {
    const g = await found("ada", { app: "old", rules: 1 });
    for (const n of ["bob", "carol", "gone"]) await g.join(n, ["ada"], "old");
    for (const n of ["ada", "bob", "carol"]) await g.restart(n, "new");
    await g.d("ada").s.moveToSecondRules();
    await g.settle();
    expect(g.d("bob").s.view.value?.rules).toBe(1);
    // Someone comes in, and the member who never opens the app again is excluded.
    await g.join("eve", ["bob"]);
    await g.exclude("gone", ["ada", "bob", "carol"]);
    await g.settle();
    const live = g.all.filter((d) => d.name !== "gone");
    for (const d of live) expect(d.s.view.value?.rules).toBe(2);
    everyone(g, "ada", "bob", "carol", "eve");
    expect(new Set(live.map((d) => d.s.view.value?.rulesId)).size).toBe(1);
  });

  test("changes key when an app that is not updated gives it to someone excluded", async () => {
    const g = await moved("bob", "carol", "dan", "eve");
    await g.exclude("dan", ["ada", "carol", "eve", "bob"]);
    await g.settle();
    const key = g.d("bob").s.view.value?.currentKey as Uint8Array;
    expect(key).toBeDefined();
    // Bob's phone had the published app open: to it, dan is a member who lacks the key.
    const bob = g.d("bob").s;
    const dan = g.d("dan").s.me;
    for (const ev of createKeyEvents(bob.g, bob.me, key, [
      { box: dan.card.box, boxKey: dan.boxKey },
    ]))
      await bob.publish(ev);
    await g.settle();
    await g.write("ada", "after the leak");
    await g.settle();
    expect(titles(g.d("dan"))).toEqual(["before"]);
    for (const n of ["carol", "eve"]) expect(titles(g.d(n))).toContain("after the leak");
    // The next key does not go to bob by itself, or it would leak the same way. Someone decides.
    expect(titles(g.d("bob"))).not.toContain("after the leak");
    expect(g.d("ada").s.view.value?.lateMembers.map((m) => m.name)).toEqual(["bob"]);
    await expect(g.write("bob", "nobody but members")).rejects.toThrow("give you the group's key");
    await g.d("ada").s.giveKey(bob.me.card.key);
    await g.settle();
    expect(titles(g.d("bob"))).toContain("after the leak");
    await g.write("bob", "back");
    await g.settle();
    expect(titles(g.d("carol"))).toContain("back");
    expect(titles(g.d("dan"))).toEqual(["before"]);
  });

  test("is not taken back by its founder once she is out", async () => {
    const g = await moved("bob", "carol", "dan");
    await g.exclude("ada", ["bob", "carol", "dan"]);
    await g.settle();
    const { s } = g.d("ada");
    const id = await s.publish(createRules(s.g, s.me, [s.me.card.key], [], 1000));
    await claim(g.d("ada"), id);
    await g.settle();
    everyone(g, "bob", "carol", "dan");
    // Someone new, with an older link: two lists are signed, so they are not let in on a guess.
    const eve = await g.add("eve");
    await g.sync();
    expect(eve.s.doubt.value).toBe(true);
    expect(eve.s.view.value?.me).toBeUndefined();
    // Bob's link says which one he follows. Opened on the same device, it settles it.
    const link = parseInvite(`https://x/#${inviteFragment(g.d("bob").s.invitation())}`);
    expect(link?.rules).toBe(g.d("bob").s.view.value?.rulesId as string);
    expect(link?.rules).not.toBe(id);
    eve.s.pinMove(link?.rules);
    await g.sync();
    expect(names(eve)).toBe("bob,carol,dan");
    await g.d("bob").s.vouch(eve.s.me.card);
    await g.settle();
    everyone(g, "bob", "carol", "dan", "eve");
  });

  test("a founder cannot leave members out of the list without their device noticing", async () => {
    const g = await found("ada", { rules: 1 });
    for (const n of ["bob", "carol", "dan", "eve"]) await g.join(n, ["ada"]);
    const { s } = g.d("ada");
    const list = ["ada", "carol"].map((n) => g.d(n).s.me.card.key);
    const rules = createRules(s.g, s.me, list, []);
    await s.publish(rules);
    // Even with an accomplice whose modified app agrees.
    const carol = g.d("carol").s;
    await carol.publish(createAgree(carol.g, carol.me, eventId(rules)));
    for (const n of ["ada", "carol"]) await claim(g.d(n), eventId(rules));
    await g.settle();
    for (const n of ["bob", "dan", "eve"]) {
      expect(g.d(n).s.view.value?.rules).toBe(1);
      expect(names(g.d(n))).toBe("ada,bob,carol,dan,eve");
      expect(g.d(n).s.doubt.value).toBe(true);
    }
  });
});

describe("someone who comes in after two exclusions in a row", () => {
  // The second motion is sealed with the key the first exclusion led to, which they do not have.
  for (const kind of ["new", "older", "moved"] as const)
    test(`sees the same people out, in ${kind === "moved" ? "a moved" : kind === "new" ? "a new" : "an older"} group`, async () => {
      const names4 = ["bob", "carol", "dan", "eve"];
      const g =
        kind === "moved"
          ? await moved(...names4)
          : await found("ada", kind === "new" ? {} : { rules: 1 });
      if (kind !== "moved") for (const n of names4) await g.join(n, ["ada"]);
      await g.exclude("eve", ["ada", "bob", "carol"]);
      await g.settle();
      await g.write("ada", "after eve");
      await g.exclude("dan", ["ada", "bob", "carol"]);
      await g.settle();
      await g.write("ada", "after dan");
      const inv = g.d("ada").s.invitation();
      await g.add("gay", "new", inv);
      await g.sync();
      for (const n of ["ada", "bob"]) await g.d(n).s.vouch(g.d("gay").s.me.card);
      await g.settle();
      const rest = ["ada", "bob", "carol", "gay"];
      everyone(g, ...rest);
      expect(excluded(g.d("gay"))).toBe("dan,eve");
      await g.write("gay", "hello");
      await g.settle();
      for (const n of rest)
        expect(
          titles(g.d(n))
            .filter((x) => x !== "before")
            .sort(),
        ).toEqual(["after dan", "after eve", "hello"]);
      for (const n of ["dan", "eve"])
        for (const x of ["after dan", "hello"]) expect(titles(g.d(n))).not.toContain(x);
      expect(titles(g.d("eve"))).not.toContain("after eve");
    });

  test("comes in whoever vouched first, and even if only one member is left", async () => {
    const g = await found("ada");
    for (const n of ["bob", "carol", "dan"]) await g.join(n, ["ada"]);
    await g.exclude("dan", ["ada", "bob", "carol"]);
    await g.settle();
    await g.exclude("carol", ["ada", "bob"]);
    await g.settle();
    // Carol and dan, who are out, are the first to vouch.
    const gay = await g.add("gay");
    await give(g.d("ada"), gay);
    await give(g.d("carol"), gay);
    await idle(gay);
    await g
      .d("carol")
      .s.vouch(gay.s.me.card)
      .catch(() => {});
    await g.sync();
    for (const n of ["ada", "bob"]) await g.d(n).s.vouch(gay.s.me.card);
    await g.settle();
    everyone(g, "ada", "bob", "gay");
    expect(excluded(gay)).toBe("carol,dan");
  });
});

test("a group with old and new devices, never moved: both agree on everything", async () => {
  const g = await found("ada", { app: "old", rules: 1 });
  await g.join("bob", ["ada"], "new");
  await g.join("carol", ["bob"], "old");
  await g.join("dan", ["carol"], "new");
  await g.join("eve", ["dan"], "old");
  everyone(g, "ada", "bob", "carol", "dan", "eve");
  await g.exclude("eve", ["bob", "carol", "ada"]);
  await g.write("dan", "right after");
  await g.settle();
  everyone(g, "ada", "bob", "carol", "dan");
  await g.write("ada", "from an old app");
  await g.settle();
  for (const n of ["ada", "bob", "carol", "dan"])
    expect(titles(g.d(n)).sort()).toEqual(["from an old app", "right after"]);
  expect(titles(g.d("eve"))).toEqual([]);
  expect(joinRecord(g.inv).rules).toBeUndefined();
});

test("what a new key opens is read, even if another key stops counting at the same time", async () => {
  const g = await found("ada", { rules: 1 });
  for (const n of ["bob", "carol", "dan", "eve"]) await g.join(n, ["ada"]);
  const [ada, bob, carol, dan, eve] = ["ada", "bob", "carol", "dan", "eve"].map((n) => g.d(n));
  if (!ada || !bob || !carol || !dan || !eve) throw new Error("no group");
  // Everyone but bob, and eve herself, hears of her exclusion.
  const three = [ada, carol, dan];
  const id = await ada.s.createPoll({
    q: "Exclude eve?",
    options: ["yes", "no"],
    multi: false,
    closes: Date.now() + 60_000,
    exclude: eve.s.me.card.key,
  });
  await g.sync(three);
  for (const d of three) await d.s.vote(id, [0]);
  await g.sync(three);
  g.clock.pass(61_000);
  for (const d of three) await idle(d);
  // Eve gives bob a key, which counts for him until he hears of it too.
  const to = eve.s.view.value?.members ?? [];
  for (const ev of createKeyEvents(eve.s.g, eve.s.me, randomBytes(32), to)) await eve.s.publish(ev);
  await give(eve, bob);
  await idle(bob);
  expect(bob.s.view.value?.keys.size).toBe(2);
  g.clock.pass(1000);
  await g.settle(three);
  await ada.s.createAction({
    title: "with the new key",
    details: "",
    threshold: 1,
    closes: Date.now() + 3_600_000,
  });
  // All of it in one go: one key goes, another comes.
  const inside = bob.s as unknown as { recomputing: boolean };
  inside.recomputing = true;
  await give(ada, bob);
  inside.recomputing = false;
  await idle(bob);
  expect(names(bob)).toBe("ada,bob,carol,dan");
  expect(bob.s.view.value?.keys.size).toBe(2);
  expect(titles(bob)).toEqual(["with the new key"]);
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
