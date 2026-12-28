/**
 * What someone typed or picked is still there after what a phone and a browser do to a page (sleep,
 * another tab, a refused save), and the forms say what happened instead of doing something else.
 */
import { expect, type Page, test } from "@playwright/test";
import { BASE, close, found, HOST, open, type Person, person, tab, text } from "./helpers";

/** What the app hears when a phone gets its connection back. */
async function online(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // The group starts again from what is stored: long enough for the old screen to be gone.
  await page.waitForTimeout(500);
}

/** Another tab opens in front, then the person comes back to this one. */
async function overtakenAndBack(p: Person): Promise<void> {
  const second = await p.ctx.newPage();
  await second.goto(`${BASE}/?nosw`);
  await expect(p.page.getByRole("heading", { name: "agora is open in another tab" })).toBeVisible();
  await p.page.bringToFront();
  await p.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(p.page.getByRole("button", { name: "Scan", exact: true })).toBeVisible();
}

/** From now on, makes the browser refuse to read or write the profile (or lets it again). */
const refuse = (page: Page, what: "put" | "get" | null) =>
  page.evaluate((w) => {
    (window as { refused?: string | null }).refused = w;
  }, what);

async function refusable(p: Person): Promise<void> {
  await p.ctx.addInitScript(() => {
    const proto = IDBObjectStore.prototype;
    const { put, get } = proto;
    const stop = (store: IDBObjectStore, what: string) => {
      if (store.name === "profile" && (window as { refused?: string | null }).refused === what)
        throw new DOMException("full", "QuotaExceededError");
    };
    proto.put = function (...args) {
      stop(this, "put");
      return put.apply(this, args);
    };
    proto.get = function (...args) {
      stop(this, "get");
      return get.apply(this, args);
    };
  });
}

async function startPoll(p: Person, q: string, options: [string, string]): Promise<void> {
  await tab(p, "Polls");
  await p.page.getByRole("button", { name: "+ New poll" }).click();
  await p.page.getByTestId("poll-q").fill(q);
  await p.page.getByTestId("poll-option-0").fill(options[0]);
  await p.page.getByTestId("poll-option-1").fill(options[1]);
}

const width = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

test("a poll being written survives a reconnection, another screen and another tab", async ({
  browser,
}) => {
  const ada = await person(browser, "Ada");
  await open(ada);
  await found(ada, "Club");
  await startPoll(ada, "Which evening suits everyone?", ["Monday", "Thursday"]);
  const written = async () => {
    await expect(ada.page.getByTestId("poll-q")).toHaveValue("Which evening suits everyone?");
    await expect(ada.page.getByTestId("poll-option-1")).toHaveValue("Thursday");
  };
  await online(ada.page);
  await written();
  await tab(ada, "Members");
  await tab(ada, "Polls");
  await written();
  await overtakenAndBack(ada);
  await written();

  // Published, it is not offered again; and what is picked survives a reconnection too.
  await ada.page.getByRole("button", { name: "Publish" }).click();
  await ada.page.getByTestId("polls").getByText("Which evening").click();
  await ada.page.getByRole("radio", { name: "Thursday" }).check();
  await online(ada.page);
  await expect(ada.page.getByRole("radio", { name: "Thursday" })).toBeChecked();
  await ada.page.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(ada.page.getByTestId("my-vote")).toHaveText("You voted: Thursday");
  await tab(ada, "Polls");
  await ada.page.getByRole("button", { name: "+ New poll" }).click();
  await expect(ada.page.getByTestId("poll-q")).toHaveValue("");
  await close(ada);
});

test("an invitation is still open after a look at another tab", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  const bob = await person(browser, "Bob");
  await open(ada);
  const fragment = await found(ada, "Club");
  await open(bob, fragment);
  await bob.page.getByTestId("join-name").fill("Bob");
  await overtakenAndBack(bob);
  await expect(bob.page.getByTestId("join-name")).toHaveValue("Bob");
  await expect(bob.page).toHaveURL(/#\/join$/);
  await bob.page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(bob.page.getByTestId("group-name")).toHaveText("Club");
  await close(ada, bob);
});

test("a phone waking up reconnects each group once", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  // A group holds two sockets to its one relay here: one for its log (session.ts), one for the messages that
  // introduce its devices to each other (swarm.ts).
  const PER_GROUP = 2;
  const sockets = { opened: 0, live: 0 };
  ada.page.on("websocket", (ws) => {
    sockets.opened++;
    sockets.live++;
    ws.on("close", () => sockets.live--);
  });
  await open(ada);
  await found(ada, "Club");
  await expect(ada.page.getByTestId("status")).toContainText("Relays connected");
  await expect
    .poll(() => ({ ...sockets }), { message: "sockets of one group, before waking up" })
    .toEqual({ opened: PER_GROUP, live: PER_GROUP });
  await ada.page.evaluate(() => {
    // Back online, and visible again, in the same instant.
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
  });
  await expect(ada.page.getByTestId("status")).toContainText("Relays connected");
  await ada.page.waitForTimeout(1500);
  // The two it had are closed, and two were opened, not two for each event.
  expect(
    sockets,
    `after waking up: ${sockets.live} sockets live, ${sockets.opened} opened since the start`,
  ).toEqual({ opened: 2 * PER_GROUP, live: PER_GROUP });
  await close(ada);
});

test("a number can be erased and typed again", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await open(ada);
  await ada.page.getByRole("link", { name: "Create a group" }).click();
  await ada.page.getByLabel("Group name").fill("Club");
  await ada.page.getByLabel("Your pseudonym in the group").fill("Ada");
  const vouches = ada.page.getByLabel("Vouches needed");
  await vouches.focus();
  await ada.page.keyboard.press("End");
  await ada.page.keyboard.press("Backspace");
  await expect(vouches).toHaveValue("");
  // Left empty, the group is not made with another number.
  await ada.page.getByRole("button", { name: "Create the group" }).click();
  await expect(ada.page).toHaveURL(/#\/new$/);
  await vouches.focus();
  await ada.page.keyboard.type("3");
  await expect(vouches).toHaveValue("3");
  await expect(ada.page.getByText("gets in once 3 members vouch")).toBeVisible();
  await close(ada);
});

test("a group the browser refuses to save can be made again", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await refusable(ada);
  await open(ada);
  await refuse(ada.page, "put");
  await ada.page.getByRole("link", { name: "Create a group" }).click();
  await ada.page.getByLabel("Group name").fill("Club");
  await ada.page.getByLabel("Your pseudonym in the group").fill("Ada");
  await ada.page.getByRole("button", { name: "Create the group" }).click();
  await expect(ada.page.getByText("Could not save on this device")).toBeVisible();
  await ada.page.getByRole("link", { name: "← Back" }).click();
  await expect(ada.page.getByText("No groups yet.")).toBeVisible();

  await refuse(ada.page, null);
  await ada.page.getByRole("link", { name: "Create a group" }).click();
  await expect(ada.page.getByLabel("Group name")).toHaveValue("Club");
  await ada.page.getByRole("button", { name: "Create the group" }).click();
  await expect(ada.page.getByTestId("group-name")).toHaveText("Club");
  await open(ada);
  await expect(ada.page.getByTestId("groups").locator("li")).toHaveCount(1);
  await close(ada);
});

test("a lock that could not be set or opened says why", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await refusable(ada);
  await open(ada);
  await found(ada, "Club");
  await ada.page.getByRole("link", { name: "Settings" }).click();
  const lock = async () => {
    await ada.page.getByLabel("Passphrase", { exact: true }).fill("correct horse battery");
    await ada.page.getByLabel("Repeat it").fill("correct horse battery");
    await ada.page.getByRole("button", { name: "Lock", exact: true }).click();
  };
  await refuse(ada.page, "put");
  await lock();
  await expect(ada.page.getByRole("main").getByText("Could not save on this device")).toBeVisible();
  await refuse(ada.page, null);
  await lock();
  await expect(ada.page.getByText("Lock on.")).toBeVisible();

  await open(ada);
  await ada.page.getByLabel("Passphrase").fill("correct horse battery");
  await refuse(ada.page, "get");
  await ada.page.getByRole("button", { name: "Unlock" }).click();
  await expect(ada.page.getByText("Browser storage is unavailable")).toBeVisible();
  await refuse(ada.page, null);
  await ada.page.getByRole("button", { name: "Unlock" }).click();
  await expect(ada.page.getByTestId("groups")).toContainText("Club");
  await close(ada);
});

test("a vote sent after the poll closed says it was not sent", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await ada.page.clock.install();
  await open(ada);
  await found(ada, "Club");
  await startPoll(ada, "Lunch?", ["Pizza", "Salad"]);
  await ada.page.getByRole("button", { name: "Publish" }).click();
  await ada.page.getByTestId("polls").getByText("Lunch?").click();
  await ada.page.getByRole("radio", { name: "Salad" }).check();
  // The phone slept until after the end: the time moved on, no timer ran.
  await ada.page.clock.setSystemTime(Date.now() + 73 * 3_600_000);
  await ada.page.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(ada.page.getByRole("alert")).toHaveText(
    "It closed before you sent this: your choice was not sent.",
  );
  await expect(ada.page.getByText("You did not vote before it closed.")).toBeVisible();
  await expect(ada.page.getByTestId("voters")).toHaveText("0/1 voted");
  await close(ada);
});

test("Enter in an answer goes to the next one, it does not publish", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await open(ada);
  await found(ada, "Club");
  await startPoll(ada, "Lunch?", ["Pizza", "Salad"]);
  await ada.page.getByTestId("poll-option-0").press("Enter");
  await expect(ada.page.getByTestId("poll-option-1")).toBeFocused();
  await ada.page.keyboard.press("Enter");
  await expect(ada.page.getByTestId("poll-option-2")).toBeFocused();
  await ada.page.keyboard.type("Soup");
  await ada.page.getByRole("button", { name: "Publish" }).click();
  await ada.page.getByTestId("polls").getByText("Lunch?").click();
  await expect(ada.page.getByRole("radio")).toHaveCount(3);
  await close(ada);
});

test("the scanner goes on after a code it does not know, and holds the focus", async ({
  browser,
}) => {
  const ada = await person(browser, "Ada");
  await ada.ctx.addInitScript(() => {
    const w = window as { code?: string; BarcodeDetector?: unknown };
    w.BarcodeDetector = class {
      async detect() {
        return w.code ? [{ rawValue: w.code }] : [];
      }
    };
    if (!navigator.mediaDevices) return;
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      setInterval(() => ctx?.fillRect(0, 0, canvas.width, canvas.height), 50);
      return canvas.captureStream(20);
    };
  });
  const show = (code: string) =>
    ada.page.evaluate((c) => {
      (window as { code?: string }).code = c;
    }, code);
  await open(ada);
  await found(ada, "Club");
  const link = await text(ada, "invite-link");
  await ada.page.getByRole("link", { name: "agora" }).click();

  await ada.page.getByTestId("scan").click();
  const dialog = ada.page.getByRole("dialog", { name: "Scan a code" });
  await expect(dialog).toBeFocused();
  for (let i = 0; i < 6; i++) {
    await ada.page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
  }
  await ada.page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(ada.page.getByTestId("scan")).toBeFocused();

  await ada.page.getByTestId("scan").click();
  await show("https://example.org/menu");
  await expect(ada.page.getByTestId("scan-error")).toHaveText("This is not an agora code.");
  await show(link);
  await expect(dialog).toBeHidden();
  await expect(ada.page.getByTestId("group-name")).toHaveText("Club");
  await close(ada);
});

test("a motion to exclude someone is asked about first", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  const bob = await person(browser, "Bob");
  await open(ada);
  const fragment = await found(ada, "Club");
  await open(bob, fragment);
  await bob.page.getByTestId("join-name").fill("Bob");
  await bob.page.getByRole("button", { name: "Join", exact: true }).click();
  const card = await text(bob, "my-card");
  await ada.page.getByText("Paste their code", { exact: true }).click();
  await ada.page.getByTestId("card-input").fill(card);
  await ada.page.getByRole("button", { name: "Check the card" }).click();
  await ada.page.getByTestId("confirm-vouch").click();
  await expect(ada.page.getByTestId("members").locator(".member")).toHaveCount(2);

  ada.page.removeAllListeners("dialog");
  const asked = new Promise<string>((resolve) => {
    ada.page.once("dialog", (d) => {
      resolve(d.message());
      void d.dismiss();
    });
  });
  await ada.page.getByRole("button", { name: "Propose exclusion" }).click();
  await expect(ada.page.getByTestId("members")).toBeVisible();
  await tab(ada, "Polls");
  await expect(ada.page.getByText("No polls yet.")).toBeVisible();
  expect(await asked).toContain("Propose to exclude Bob?");
  await close(ada, bob);
});

test("servers are checked before they are saved, and the default ones come back", async ({
  browser,
}) => {
  const ada = await person(browser, "Ada");
  await open(ada);
  await ada.page.getByRole("link", { name: "Settings" }).click();
  const relays = ada.page.getByLabel("Nostr relays (one per line)");
  const before = await relays.inputValue();
  await relays.fill("relay.example.org");
  await ada.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ada.page.getByRole("alert")).toContainText('"relay.example.org"');
  await open(ada);
  await ada.page.getByRole("link", { name: "Settings" }).click();
  await expect(relays).toHaveValue(before);
  await ada.page.getByRole("button", { name: "Default servers" }).click();
  await expect(relays).toHaveValue(/^wss:\/\//);
  await close(ada);
});

test("a copy the browser refuses is not said to be done", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await open(ada);
  await found(ada, "Club");
  await ada.page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
  });
  await ada.page.getByRole("button", { name: "Copy", exact: true }).first().click();
  await expect(ada.page.getByRole("button", { name: "Not copied: select the text" })).toBeVisible();
  await close(ada);
});

test("at 360 px, nothing people write makes a page scroll sideways", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await ada.page.setViewportSize({ width: 360, height: 740 });
  const long = `https://example.org/${"a".repeat(170)}`;
  await open(ada);
  expect(await width(ada.page)).toBeLessThanOrEqual(360);
  await ada.page.getByRole("link", { name: "Create a group" }).click();
  expect(await width(ada.page)).toBeLessThanOrEqual(360);
  await ada.page.getByLabel("Group name").fill("G".repeat(64));
  await ada.page.getByLabel("Description (optional)").fill(`Agenda\n${long}`);
  await ada.page.getByLabel("Your pseudonym in the group").fill("M".repeat(64));
  await ada.page.getByRole("button", { name: "Create the group" }).click();
  await expect(ada.page.getByTestId("members")).toBeVisible();
  expect(await width(ada.page)).toBeLessThanOrEqual(360);

  await startPoll(ada, long, [long, "No"]);
  await ada.page.getByRole("button", { name: "Publish" }).click();
  await ada.page.getByTestId("polls").getByText(long).click();
  await expect(ada.page.getByTestId("results")).toBeVisible();
  expect(await width(ada.page)).toBeLessThanOrEqual(360);

  await tab(ada, "Actions");
  await ada.page.getByRole("button", { name: "+ New action" }).click();
  await ada.page.getByTestId("action-title").fill(long);
  await ada.page.getByLabel("Details (optional)").fill(long);
  await ada.page.getByRole("button", { name: "Publish" }).click();
  await expect(ada.page.getByTestId("action")).toBeVisible();
  expect(await width(ada.page)).toBeLessThanOrEqual(360);
  await ada.page.getByRole("link", { name: "Settings" }).click();
  expect(await width(ada.page)).toBeLessThanOrEqual(360);
  await close(ada);
});

test("a tab taken over while it unlocks does not write its older groups back", async ({
  browser,
}) => {
  const ada = await person(browser, "Ada");
  // The page derives the key itself, when this test says so.
  await ada.ctx.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const w = window as { held?: (() => void) | null };
      const send = () => (post as (...a: unknown[]) => void).apply(this, args);
      if (w.held === null && (args[0] as { kind?: string }).kind === "argon2") w.held = send;
      else send();
    } as typeof post;
  });
  await open(ada);
  await found(ada, "First club");
  await ada.page.getByRole("link", { name: "Settings" }).click();
  await ada.page.getByLabel("Passphrase", { exact: true }).fill("correct horse battery");
  await ada.page.getByLabel("Repeat it").fill("correct horse battery");
  await ada.page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(ada.page.getByText("Lock on.")).toBeVisible();

  const unlock = async (page: Page) => {
    await page.getByLabel("Passphrase").fill("correct horse battery");
    await page.getByRole("button", { name: "Unlock" }).click();
  };
  await open(ada);
  await ada.page.evaluate(() => {
    (window as { held?: (() => void) | null }).held = null;
  });
  await unlock(ada.page);
  await ada.page.waitForFunction(() => !!(window as { held?: unknown }).held);
  const second = await ada.ctx.newPage();
  await second.goto(`${BASE}/?nosw`);
  await expect(
    ada.page.getByRole("heading", { name: "agora is open in another tab" }),
  ).toBeVisible();
  await unlock(second);
  await expect(second.getByTestId("groups")).toContainText("First club");

  await ada.page.evaluate(() => (window as unknown as { held: () => void }).held());
  await ada.page.waitForTimeout(3000);
  await expect(
    ada.page.getByRole("heading", { name: "agora is open in another tab" }),
  ).toBeVisible();
  await expect(ada.page.getByTestId("groups")).toHaveCount(0);
  await close(ada);
});

test("the group joined is the one of the last invitation opened", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  const bob = await person(browser, "Bob");
  await open(ada);
  const first = await found(ada, "Chess");
  await open(ada);
  const second = await found(ada, "Choir");
  await open(bob, first);
  await bob.page.getByTestId("join-name").fill("Bob");
  await bob.page.getByRole("button", { name: "Scan", exact: true }).click();
  await bob.page.getByTestId("scan-input").fill(`${BASE}/${second}`);
  await bob.page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(bob.page.getByTestId("join-name")).toHaveValue("Bob");
  await bob.page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(bob.page.getByTestId("group-name")).toHaveText("Choir");
  await close(ada, bob);
});

test("a threshold that a newcomer makes possible is the one published", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  const bob = await person(browser, "Bob");
  await open(ada);
  const fragment = await found(ada, "Club", { tickets: true });
  await ada.page.getByTestId("make-passwords").click();
  const password = await text(ada, "password");
  await open(bob, fragment);
  await bob.page.getByRole("button", { name: "Join", exact: true }).click();
  await bob.page.getByTestId("delay-admit").uncheck();

  await tab(ada, "Actions");
  await ada.page.getByRole("button", { name: "+ New action" }).click();
  await ada.page.getByTestId("action-title").fill("Walk out");
  await ada.page.getByTestId("action-threshold").fill("2");
  await bob.page.getByTestId("entry-password").fill(password);
  await bob.page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(ada.page.getByTestId("action-threshold")).toHaveAttribute("max", "2");
  await expect(ada.page.getByTestId("action-threshold")).toHaveValue("2");
  await ada.page.getByRole("button", { name: "Publish" }).click();
  await expect(ada.page.getByTestId("pledged")).toContainText("2");
  await close(ada, bob);
});

test("a group is not made with a name of spaces", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await open(ada);
  await ada.page.getByRole("link", { name: "Create a group" }).click();
  await ada.page.getByLabel("Group name").fill("   ");
  await ada.page.getByLabel("Your pseudonym in the group").fill("Ada");
  await expect(ada.page.getByRole("button", { name: "Create the group" })).toBeDisabled();
  await ada.page.getByLabel("Group name").fill(" Club ");
  await ada.page.getByRole("button", { name: "Create the group" }).click();
  await expect(ada.page.getByTestId("group-name")).toHaveText("Club");
  await close(ada);
});

test("what was just made is there after a reload, with no relay to give it back", async ({
  browser,
}) => {
  const ada = await person(browser, "ada", { relays: [`ws://${HOST}/nowhere`] });
  await open(ada);
  for (const name of ["Club", "Choir", "Crew"]) {
    if (name !== "Club") await ada.page.getByRole("link", { name: "← Back" }).click();
    await found(ada, name);
    await ada.page.reload();
    await expect(ada.page.getByTestId("group-name")).toHaveText(name);
    await tab(ada, "Polls");
    await ada.page.getByRole("button", { name: "+ New poll" }).click();
    await ada.page.getByTestId("poll-q").fill(`Where for ${name}?`);
    await ada.page.getByTestId("poll-option-0").fill("Here");
    await ada.page.getByTestId("poll-option-1").fill("There");
    await ada.page.getByRole("button", { name: "Publish" }).click();
    await expect(ada.page.getByTestId("polls").getByText(`Where for ${name}?`)).toBeVisible();
    await ada.page.reload();
    await expect(ada.page.getByTestId("polls").getByText(`Where for ${name}?`)).toBeVisible();
  }
  await close(ada);
});
