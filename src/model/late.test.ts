/**
 * What arrives late: a vote, an agreement, a newcomer who had not heard. A result the devices of
 * most members saw is not changed by it, and everyone still sees what the result comes from.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { claim, type Device, excluded, Group, give, idle, names, titles } from "../../test/devices";
import { randomBytes } from "../lib/bytes";
import { createKeyEvents, createRules } from "./author";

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
const poll = (d: Device, id: string) => d.s.view.value?.polls.find((p) => p.id === id);
const exclusion = (by: Device, target: Device) =>
  by.s.createPoll({
    q: `Exclude ${target.name}?`,
    options: ["yes", "no"],
    multi: false,
    closes: Date.now() + 60_000,
    exclude: target.s.me.card.key,
  });

describe("an exclusion that took effect", () => {
  /** Six members let in by ticket; fay is excluded, then eve by three of the five left. */
  async function twice(o: { heard: "of both" | "of the first" }) {
    const g = await found("ada", { tickets: true });
    for (const n of ["bob", "carol", "dan", "eve", "fay"]) {
      const d = await g.add(n);
      await g.sync();
      await g.ticket(d);
    }
    await g.settle();
    everyone(g, "ada", "bob", "carol", "dan", "eve", "fay");
    await g.exclude("fay", ["ada", "bob", "carol", "dan"]);
    await g.settle();
    const inside = [...g.all];
    const gay = await g.add("gay");
    if (o.heard === "of the first") await give(g.d("ada"), gay);
    const id = await exclusion(g.d("ada"), g.d("eve"));
    await g.sync(inside);
    for (const n of ["ada", "bob", "carol"]) await g.d(n).s.vote(id, [0]);
    await g.sync(inside);
    g.clock.pass(61_000);
    for (const d of inside) await idle(d);
    await g.settle(inside);
    expect(excluded(g.d("ada"))).toBe("eve,fay");
    if (o.heard === "of both") await give(g.d("ada"), gay);
    await idle(gay);
    // The second motion is sealed with a key she does not have: she cannot read it either way.
    expect(poll(gay, id)).toBeUndefined();
    await g.ticket(gay);
    await g.settle();
    return { g, id };
  }

  test("is not undone by someone who comes in with a ticket after it", async () => {
    const { g } = await twice({ heard: "of both" });
    everyone(g, "ada", "bob", "carol", "dan", "gay");
    for (const n of ["ada", "bob", "carol", "dan", "gay"]) expect(excluded(g.d(n))).toBe("eve,fay");
    await g.write("gay", "hello");
    await g.settle();
    expect(titles(g.d("dan"))).toEqual(["hello"]);
    expect(titles(g.d("eve"))).toEqual([]);
  });

  test("nor by someone who had not heard of it when they came in", async () => {
    const { g, id } = await twice({ heard: "of the first" });
    for (const n of ["ada", "bob", "carol", "dan"]) {
      expect(names(g.d(n))).toBe("ada,bob,carol,dan,gay");
      expect(excluded(g.d(n))).toBe("eve,fay");
      expect(poll(g.d(n), id)).toMatchObject({ passed: true, needed: 3 });
      // She did not say she came after it: a member confirms her.
      expect(g.d(n).s.view.value?.lateMembers.map((m) => m.name)).toEqual(["gay"]);
    }
  });
});

test("a motion shows until it closes, whoever in its ring a late vote excludes", async () => {
  const g = await found("ada");
  for (const n of ["bob", "carol", "dan", "eve"]) await g.join(n, ["ada"]);
  const [ada, bob, carol, dan, eve] = g.all as [Device, Device, Device, Device, Device];
  const first = await exclusion(ada, eve);
  await g.sync();
  for (const d of [ada, bob]) await d.s.vote(first, [0]);
  // The third yes stays on carol's phone.
  await g.sync();
  await carol.s.vote(first, [0]);
  const online = [ada, bob, dan, eve];
  g.clock.pass(61_000);
  for (const d of online) await idle(d);
  expect(excluded(ada)).toBe("");
  const second = await exclusion(ada, dan);
  await g.sync(online);
  for (const d of [ada, bob, eve]) await d.s.vote(second, [0]);
  await g.sync(online);
  g.clock.pass(1000);
  await g.sync();
  for (const d of [ada, bob, carol]) {
    expect([d.name, excluded(d)]).toEqual([d.name, "eve"]);
    expect(poll(d, second)).toMatchObject({ closed: false, counts: [3, 0] });
  }
  // It can still be voted on, and its result is the one everybody sees.
  await carol.s.vote(second, [0]);
  await g.sync();
  g.clock.pass(61_000);
  await g.settle();
  for (const d of [ada, bob, carol]) {
    expect([d.name, excluded(d)]).toEqual([d.name, "dan,eve"]);
    expect(poll(d, second)).toMatchObject({ closed: true, passed: true, counts: [4, 0] });
  }
});

describe("a move the founder replaced", () => {
  for (const away of [["bob"], ["bob", "dan"]])
    test(`does not come back with the late agreement of ${away.join(" and ")}`, async () => {
      const g = await found("ada", { app: "old", rules: 1 });
      for (const n of away) await g.join(n, ["ada"], "old");
      for (const n of ["ada", ...away]) await g.restart(n, "new");
      const ada = g.d("ada");
      await ada.s.moveToSecondRules();
      const others = away.map((n) => g.d(n));
      for (const d of others) await give(ada, d);
      // They agree out of ada's reach, whatever their devices do between themselves.
      await g.settle(others);
      // Meanwhile she lets carol in, whose app is not updated: she proposes again.
      const carol = await g.add("carol", "old");
      await give(ada, carol);
      await idle(carol);
      await ada.s.vouch(carol.s.me.card);
      await g.settle([ada, carol]);
      expect(names(ada)?.includes("carol")).toBe(true);
      await g.settle();
      const all = ["ada", "carol", ...away];
      everyone(g, ...all);
      for (const d of [ada, ...others]) {
        expect([d.name, d.s.view.value?.rules]).toEqual([d.name, 1]);
        expect(d.s.pendingMove.value?.missing).toEqual([carol.s.me.card.key]);
      }
      // The group moves with her, once her app is updated.
      await g.restart("carol", "new");
      await g.settle();
      everyone(g, ...all);
      for (const d of g.all) expect([d.name, d.s.view.value?.rules]).toEqual([d.name, 2]);
    });

  test("cannot be kept for later by a founder who gets excluded", async () => {
    const g = await found("ada", { rules: 1 });
    for (const n of ["bob", "carol", "dan"]) await g.join(n, ["ada"]);
    const ada = g.d("ada");
    await ada.s.moveToSecondRules();
    const rest = g.all.filter((d) => d !== ada);
    for (const d of rest) await give(ada, d);
    await g.settle(rest);
    const [move] = [...(ada.s as unknown as { events: Map<string, { t: string }> }).events].filter(
      ([, ev]) => ev.t === "rules",
    );
    // Everyone agreed, and her device, which says it last, did not.
    await g.join("eve", ["bob"]);
    await g.exclude("ada", ["bob", "carol", "dan", "eve"]);
    await g.settle(g.all.filter((d) => d !== ada));
    await claim(ada, move?.[0] as string);
    await g.settle();
    everyone(g, "bob", "carol", "dan", "eve");
    for (const n of ["bob", "carol", "dan", "eve"]) expect(excluded(g.d(n))).toBe("ada");
  });

  test("someone let in while the group moves is still in after it", async () => {
    const g = await found("ada", { rules: 1 });
    for (const n of ["bob", "dan"]) await g.join(n, ["ada"]);
    const [ada, bob, dan] = g.all as [Device, Device, Device];
    await ada.s.moveToSecondRules();
    await give(ada, bob);
    await idle(bob);
    await bob.s.maintain();
    // Ada and dan go on without bob, who has not heard that dan agreed.
    await give(bob, ada);
    await g.settle([ada, dan]);
    expect(ada.s.view.value?.rules).toBe(2);
    expect(bob.s.view.value?.rules).toBe(1);
    const carol = await g.add("carol");
    await give(bob, carol);
    await idle(carol);
    await bob.s.vouch(carol.s.me.card);
    await g.settle([bob, carol]);
    expect(names(carol)).toBe("ada,bob,carol,dan");
    await g.settle();
    everyone(g, "ada", "bob", "carol", "dan");
  });
});

test("an invitation opened before the app has read its events settles which list is right", async () => {
  const g = await found("ada", { rules: 1 });
  for (const n of ["bob", "carol", "dan"]) await g.join(n, ["ada"]);
  await g.d("ada").s.moveToSecondRules();
  await g.settle();
  await g.exclude("ada", ["bob", "carol", "dan"]);
  await g.settle();
  const ada = g.d("ada");
  // Ada signs a list of her own.
  const rules = createRules(ada.s.g, ada.s.me, [ada.s.me.card.key], [], 1000);
  await claim(ada, await ada.s.publish(rules));
  await g.settle();
  const eve = await g.add("eve");
  await g.sync();
  expect(eve.s.doubt.value).toBe(true);
  const link = g.d("bob").s.invitation();
  expect(link.rules).toBeDefined();
  const again = await g.restart("eve", "new", (s) => s.pinMove(link.rules));
  await idle(again);
  expect(again.s.doubt.value).toBe(false);
  expect(names(again)).toBe("bob,carol,dan");
});

test("whoever is vouched for while another newcomer is expected has their turn", async () => {
  const g = await found("ada");
  const ada = g.d("ada");
  const bob = await g.add("bob");
  const carol = await g.add("carol");
  await g.sync();
  await ada.s.vouch(bob.s.me.card);
  await ada.s.vouch(carol.s.me.card);
  // Bob never opens the app again.
  const online = [ada, carol];
  await g.settle(online);
  expect(names(ada)).toBe("ada");
  g.clock.pass(11 * 60_000);
  await g.settle(online);
  for (const d of online) expect([d.name, names(d)]).toEqual([d.name, "ada,carol"]);
});

test("whoever comes in after a move reads what was written with a key of before it", async () => {
  const g = await found("ada", { rules: 1 });
  for (const n of ["bob", "carol"]) await g.join(n, ["ada"]);
  const ada = g.d("ada");
  // A key nobody was left out of: it says nothing of whom it was not for.
  const to = ada.s.view.value?.members ?? [];
  for (const ev of createKeyEvents(ada.s.g, ada.s.me, randomBytes(32), to)) await ada.s.publish(ev);
  await g.settle();
  await g.write("ada", "before the move");
  await ada.s.moveToSecondRules();
  await g.settle();
  for (const d of g.all) expect([d.name, d.s.view.value?.rules]).toEqual([d.name, 2]);
  const dan = await g.add("dan", "new", ada.s.invitation());
  await g.sync();
  for (const n of ["ada", "bob"]) await g.d(n).s.vouch(dan.s.me.card);
  await g.settle();
  everyone(g, "ada", "bob", "carol", "dan");
  expect(titles(dan)).toEqual(["before the move"]);
});
