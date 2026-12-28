/** The groups and their keys on a storage of the user's own, or in a file (src/app/sync.ts). */
import { readFile } from "node:fs/promises";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { connectGithub, copySetupCode, enterSetupCode, FakeGithub, panel, syncNow } from "./github";
import { BASE, close, found, open, type Person, person, tab } from "./helpers";

const PASS = "correct horse battery";
const FILE = "localkeep/agora.lk";

interface Device extends Person {
  /** What the page and its frame asked for: paths here, whole addresses elsewhere. */
  asked: string[];
}

async function device(browser: Browser, github: FakeGithub, name = "Ada"): Promise<Device> {
  const p = await person(browser, name);
  await github.serve(p.ctx);
  const asked: string[] = [];
  p.ctx.on("request", (r) => {
    const url = new URL(r.url());
    if (url.protocol.startsWith("http")) asked.push(url.origin === BASE ? url.pathname : url.href);
  });
  p.page.on("console", (m) => {
    if (/Content Security Policy|Trusted ?Type/i.test(m.text())) p.errors.push(m.text());
  });
  return { ...p, asked };
}

async function openPanel(p: Person): Promise<void> {
  await p.page.getByRole("link", { name: "Settings" }).click();
  const setUp = p.page.getByRole("button", { name: "Set up…" });
  await expect(setUp.or(panel(p.page))).toBeVisible();
  if (await setUp.isVisible()) await setUp.click();
  await expect(panel(p.page)).toBeVisible();
}

const home = (p: Person) => p.page.getByRole("link", { name: "← Back" }).click();
const groupsOf = (p: Person) => p.page.getByTestId("groups").locator("li");

async function lock(p: Person): Promise<void> {
  await p.page.getByLabel("Passphrase", { exact: true }).first().fill(PASS);
  await p.page.getByLabel("Repeat it").fill(PASS);
  await p.page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(p.page.getByText("Lock on.")).toBeVisible();
}

/** Every value of the databases of this address, as text, by database. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const all: Record<string, string> = {};
    const settled = <T>(r: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const text = (v: unknown): string => {
      if (v instanceof ArrayBuffer) return new TextDecoder("latin1").decode(v);
      if (ArrayBuffer.isView(v)) return new TextDecoder("latin1").decode(v);
      if (typeof v !== "object" || v === null) return String(v);
      return Object.entries(v)
        .map(([k, x]) => `${k}:${text(x)}`)
        .join(" ");
    };
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await settled(indexedDB.open(name));
      const parts: string[] = [];
      for (const s of db.objectStoreNames) {
        const store = db.transaction(s).objectStore(s);
        parts.push(...(await settled(store.getAllKeys())).map(text));
        parts.push(...(await settled(store.getAll())).map(text));
      }
      db.close();
      all[name] = parts.join("\n");
    }
    return all;
  });

async function poll(p: Person, q: string): Promise<void> {
  await tab(p, "Polls");
  await p.page.getByRole("button", { name: "+ New poll" }).click();
  await p.page.getByTestId("poll-q").fill(q);
  await p.page.getByTestId("poll-option-0").fill("Monday");
  await p.page.getByTestId("poll-option-1").fill("Thursday");
  await p.page.getByRole("button", { name: "Publish" }).click();
}

async function vote(p: Person, q: string, choice: string): Promise<void> {
  await p.page.getByTestId("polls").getByText(q).click();
  await p.page.getByRole("radio", { name: choice }).check();
  await p.page.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(p.page.getByTestId("my-vote")).toHaveText(`You voted: ${choice}`);
}

test("until a storage is set up, none of it is loaded and nothing is sent", async ({ browser }) => {
  const ada = await device(browser, new FakeGithub());
  await open(ada);
  await found(ada, "Club");
  await ada.page.getByRole("link", { name: "Settings" }).click();
  await expect(ada.page.getByRole("button", { name: "Set up…" })).toBeVisible();
  expect(ada.asked.filter((x) => /^http|localkeep|\/sync-/.test(x))).toEqual([]);
  expect(Object.keys(await stored(ada.page))).toEqual(["agora"]);
  await close(ada);
});

test("a second device is the same member: its groups, and one vote in all", async ({ browser }) => {
  const github = new FakeGithub();
  const ada = await device(browser, github);
  await open(ada);
  await found(ada, "Chess Club");
  await openPanel(ada);
  await connectGithub(ada.page);
  const code = await copySetupCode(ada.page);
  const sent = github.files.get(FILE)?.bytes.toString("latin1") ?? "";
  expect(sent.slice(0, 2)).toBe("LK");
  expect(sent).not.toContain("Chess Club");

  // A vote says nothing to the storage: it would show when this person votes.
  await home(ada);
  await groupsOf(ada).getByText("Chess Club").click();
  await poll(ada, "Which evening?");
  await ada.page.waitForTimeout(500);
  const before = github.calls.length;
  await vote(ada, "Which evening?", "Monday");
  await ada.page.waitForTimeout(4000);
  expect(github.calls.slice(before)).toEqual([]);

  const phone = await device(browser, github);
  await open(phone);
  await openPanel(phone);
  await enterSetupCode(phone.page, code);
  await home(phone);
  await groupsOf(phone).getByText("Chess Club").click();
  await tab(phone, "Polls");
  // Known as this member's: the key is the same.
  await phone.page.getByTestId("polls").getByText("Which evening?").click();
  await expect(phone.page.getByTestId("my-vote")).toHaveText("You voted: Monday");
  await phone.page.getByRole("button", { name: "Change my vote" }).click();
  await phone.page.getByRole("radio", { name: "Thursday" }).check();
  await phone.page.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(phone.page.getByTestId("my-vote")).toHaveText("You voted: Thursday");
  // The later one replaces the first on the other device too.
  await expect(ada.page.getByTestId("my-vote")).toHaveText("You voted: Thursday");
  await tab(phone, "Members");
  await expect(phone.page.getByTestId("members").locator("li")).toHaveCount(1);
  await close(ada, phone);
});

test("under the lock: nothing readable here, no sync while locked, and it goes on after", async ({
  browser,
}) => {
  const github = new FakeGithub();
  const ada = await device(browser, github);
  await open(ada);
  await found(ada, "Chess Club");
  await ada.page.getByRole("link", { name: "Settings" }).click();
  await lock(ada);
  await home(ada);
  await openPanel(ada);
  await connectGithub(ada.page);
  const code = await copySetupCode(ada.page);
  for (const [name, text] of Object.entries(await stored(ada.page)))
    expect(text, name).not.toMatch(/Chess Club|me\/data|github|"seed"/i);

  await open(ada);
  await expect(ada.page.getByRole("heading", { name: "Unlock" })).toBeVisible();
  const { length } = github.calls;
  await ada.page.waitForTimeout(1500);
  expect(github.calls).toHaveLength(length);
  await ada.page.getByLabel("Passphrase").fill(PASS);
  await ada.page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(groupsOf(ada)).toHaveCount(1);
  await found(ada, "Garden");
  await openPanel(ada);
  await syncNow(ada.page);
  // Taking the lock off changes nothing to it.
  await ada.page.getByRole("button", { name: "Remove the lock" }).click();
  await expect(ada.page.getByRole("button", { name: "Lock", exact: true })).toBeVisible();
  await open(ada);
  await openPanel(ada);
  await syncNow(ada.page);

  // Each device has a lock of its own, or none.
  const phone = await device(browser, github);
  await open(phone);
  await openPanel(phone);
  await enterSetupCode(phone.page, code);
  await home(phone);
  await expect(groupsOf(phone)).toHaveCount(2);

  // Left on one, left on the other, where its screen is open.
  await groupsOf(phone).getByText("Garden").click();
  await open(ada);
  await groupsOf(ada).getByText("Garden").click();
  await tab(ada, "Members");
  await ada.page.getByRole("button", { name: "Leave the group" }).click();
  await expect(groupsOf(ada)).toHaveCount(1);
  await openPanel(ada);
  await syncNow(ada.page);
  await openPanel(phone);
  await syncNow(phone.page);
  await home(phone);
  await expect(groupsOf(phone)).toHaveCount(1);
  await close(ada, phone);
});

test("erasing this device erases what the storage was set up with, and nothing there", async ({
  browser,
}) => {
  const github = new FakeGithub();
  const ada = await device(browser, github);
  await open(ada);
  await found(ada, "Chess Club");
  await openPanel(ada);
  await connectGithub(ada.page);
  const code = await copySetupCode(ada.page);
  const file = github.files.get(FILE)?.sha;
  await ada.page.getByRole("button", { name: "Erase everything on this device" }).click();
  await expect(ada.page.getByText("No groups yet.")).toBeVisible();
  await ada.page.waitForTimeout(1500);
  expect(github.files.get(FILE)?.sha).toBe(file);
  const left = await stored(ada.page);
  expect(left["localkeep:agora"] ?? "").toBe("");
  expect(await ada.page.evaluate(() => Object.keys(localStorage).join())).not.toContain(
    "localkeep",
  );
  // And from there it all comes back.
  await openPanel(ada);
  await enterSetupCode(ada.page, code);
  await home(ada);
  await expect(groupsOf(ada)).toHaveCount(1);
  await close(ada);
});

test("a backup file asks for a passphrase, and brings the groups back", async ({ browser }) => {
  const ada = await device(browser, new FakeGithub());
  await open(ada);
  await found(ada, "Chess Club");
  await openPanel(ada);
  await panel(ada.page).getByRole("button", { name: "Export to a file" }).click();
  await expect(panel(ada.page).getByRole("status")).toContainText("at least 12 characters");
  await panel(ada.page).locator("#export-pass").fill(PASS);
  const download = ada.page.waitForEvent("download");
  await panel(ada.page).getByRole("button", { name: "Export to a file" }).click();
  const path = await (await download).path();
  expect((await readFile(path)).toString("latin1")).not.toContain("Chess Club");

  const phone = await device(browser, new FakeGithub());
  await open(phone);
  await openPanel(phone);
  await panel(phone.page).getByLabel("File to import").setInputFiles(path);
  await panel(phone.page).locator("#import-pass").fill("not that passphrase");
  await panel(phone.page).getByRole("button", { name: "Import the file" }).click();
  await expect(panel(phone.page).getByRole("alert")).toContainText("Wrong or missing passphrase");
  await panel(phone.page).locator("#import-pass").fill(PASS);
  await panel(phone.page).getByRole("button", { name: "Import the file" }).click();
  await expect(panel(phone.page).getByRole("status")).toContainText("1 added");
  await home(phone);
  await expect(groupsOf(phone)).toHaveText(/Chess Club/);
  expect(phone.asked.filter((x) => x.startsWith("http"))).toEqual([]);
  await close(ada, phone);
});

test("it works from the installed app, whose worker serves its own files", async ({ browser }) => {
  const github = new FakeGithub();
  const ada = await device(browser, github);
  await ada.page.goto(`${BASE}/`);
  await ada.page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
  await ada.page.reload();
  await expect.poll(() => ada.page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await found(ada, "Chess Club");
  await openPanel(ada);
  await connectGithub(ada.page);
  expect(github.files.has(FILE)).toBe(true);
  await close(ada);
});
