/**
 * App state: the profile (groups joined, keys), its optional passphrase
 * lock, one live session per group, and the current screen (from the URL).
 *
 * One tab at a time: two tabs would each hold the profile and overwrite each
 * other's saves (a group joined in one could vanish), so a Web Lock picks the
 * active tab; another one offers to take over.
 */
import { signal } from "@preact/signals";
import {
  argon2Here,
  newVaultKey,
  openVault,
  sealVault,
  setKdf,
  type VaultKey,
} from "../crypto/vault";
import { fromUtf8, utf8 } from "../lib/bytes";
import { classifyCode, type Invitation, inviteFragment, parseInvite } from "../model/codes";
import type { MemberCard } from "../model/events";
import { keptOf } from "../model/kept";
import {
  foundGroup,
  type GroupRecord,
  GroupSession,
  joinRecord,
  withGenesis,
} from "../model/session";
import { IdbStore, MemoryStore, type Store } from "../model/store";
import { type Key, t } from "../ui/i18n";
import { diag, startDiagnostics, storageError } from "./diag";
import { Drafts } from "./drafts";
import { ringChecker, workerKdf } from "./ring-worker";
import { type GroupTab, hashToRoute, type Route, routeToHash } from "./router";
import { forgetOwnKeys, iceServers, settings, signalConfig } from "./settings";
import { releaseSync, sync } from "./sync-switch";

export type { GroupTab, Route };

/** Version 2: groups on pqbox (version 1 groups used X25519 boxes and cannot be read anymore). */
interface Profile {
  v: 2;
  groups: GroupRecord[];
  /** The key of what localkeep stores in this browser (./sync.ts), once a storage was asked for. */
  sync?: string;
}

const LOCKED_FLAG = "agora.locked";
const TAKEOVER_FLAG = "agora.takeover";

export const phase = signal<"loading" | "locked" | "ready" | "error" | "elsewhere">("loading");
export const route = signal<Route>({ name: "home" });
export const groups = signal<GroupRecord[]>([]);
export const locked = signal(false);
/** What is being typed; never written while the device lock is on. */
export const drafts = new Drafts(
  () => (typeof sessionStorage === "undefined" ? null : sessionStorage),
  () => !locked.value,
);
/** Bumped when a session starts or stops (the screens read sessions through it). */
export const sessionsVersion = signal(0);
/** The last save failed (storage full or unavailable): shown, so nothing is lost silently. */
export const saveError = signal(false);

const idb = typeof indexedDB === "undefined" ? null : new IdbStore();
export const store: Store = idb ?? new MemoryStore();
if (idb)
  idb.onError = (err) => {
    storageError(err);
    saveError.value = true;
  };
export const sessions = new Map<string, GroupSession>();
let vaultKey: VaultKey | null = null;
/** See `Profile.sync`. */
let atRest: string | undefined;
/** What was last said to be on this device, for a storage of the user's own. */
let told = "";
let ringCheck: ReturnType<typeof ringChecker> | null = null;
/** An invitation read from the address bar, waiting on the join screen. */
let pendingInvite: Invitation | null = null;

/** What the app's scanner read, for the screen it opened to pick up. */
export type ScanIntent =
  | { groupId: string; kind: "card"; card: MemberCard }
  | { groupId: string; kind: "request"; text: string }
  | { groupId: string; kind: "answer"; text: string }
  | { groupId: string; kind: "organizer"; text: string };

export const scanIntent = signal<ScanIntent | null>(null);
export const scanOpen = signal(false);

// ---------------------------------------------------------------------------
// Navigation

function titleOf(r: Route): string {
  if (r.name === "group") {
    const name = groups.value.find((g) => g.id === r.id)?.name;
    if (name) return `${name} · agora`;
  }
  if (r.name === "home") return t("homeTitle");
  return "agora";
}

/** Shows `r` and records it in the history (or replaces the current entry). */
export function go(r: Route, opts: { replace?: boolean } = {}): void {
  route.value = r;
  document.title = titleOf(r);
  const hash = routeToHash(r);
  if (location.hash !== hash) {
    if (opts.replace) history.replaceState(null, "", hash);
    else history.pushState(null, "", hash);
  }
  window.scrollTo?.(0, 0);
}

/** The screen the address bar names (back, forward, a link, a reload). */
function fromLocation(): void {
  const invite = parseInvite(location.hash);
  if (invite) {
    // The secret leaves the address bar (and the history) at once.
    history.replaceState(null, "", "#/join");
    openInvite(invite, true);
    return;
  }
  const r = hashToRoute(location.hash);
  if (!r) {
    go({ name: "home" }, { replace: true });
    return;
  }
  if (r.name === "join" && pendingInvite) r.invite = pendingInvite;
  // An older spelling of the same screen (#/g/…/invite): show the current one.
  if (r.name !== "join" && routeToHash(r) !== location.hash && location.hash.length > 1)
    history.replaceState(null, "", routeToHash(r));
  route.value = r;
  document.title = titleOf(r);
}

export function session(id: string): GroupSession | undefined {
  return sessions.get(id);
}

/** Opens an invitation: its group if already joined, else the join screen. */
function openInvite(invite: Invitation, replace: boolean): void {
  const existing = groups.value.find((g) => g.genesisId === invite.genesisId);
  if (existing) {
    sessions.get(existing.id)?.pinMove(invite.rules);
    go({ name: "group", id: existing.id }, { replace });
    return;
  }
  pendingInvite = invite;
  route.value = { name: "join", invite };
  document.title = "agora";
  if (location.hash !== "#/join") {
    if (replace) history.replaceState(null, "", "#/join");
    else history.pushState(null, "", "#/join");
  }
}

/** An invitation pasted on the join screen: kept like one read from the address bar. */
export function holdInvite(invite: Invitation): void {
  pendingInvite = invite;
}

/**
 * Takes any agora code from the scanner and opens what it is for: an invitation joins, a card
 * goes to vouching, a ticket request to the organizer's desk, an answer to one's admission.
 * Returns an error message key, or null when it was handled.
 */
export function handleScan(text: string): Key | null {
  const code = classifyCode(text);
  if (!code) return "codeUnknown";
  if (code.kind === "invite") {
    openInvite(code.invite, false);
    return null;
  }
  const groupId = code.code.groupId;
  const fits = (rec: GroupRecord): boolean => {
    const view = sessions.get(rec.id)?.view.value;
    if (code.kind === "card") return !!view?.me && (view.policy?.vouches ?? 0) > 0;
    if (code.kind === "request") return !!rec.organizer?.length;
    if (code.kind === "answer") return !!rec.ticket;
    return (view?.policy?.issuers.length ?? 0) > 0;
  };
  let rec: GroupRecord | undefined;
  if (groupId) {
    rec = groups.value.find((g) => g.id === groupId);
    if (!rec) return "codeOtherGroup";
    if (!fits(rec))
      return code.kind === "card"
        ? "notMemberThere"
        : code.kind === "request"
          ? "notOrganizerThere"
          : code.kind === "answer"
            ? "noTicketPending"
            : "invalidOrganizer";
  } else {
    // A version 1 code names no group: only unambiguous if one group fits.
    const candidates = groups.value.filter(fits);
    if (candidates.length !== 1) return "openGroupFirst";
    rec = candidates[0] as GroupRecord;
  }
  scanIntent.value =
    code.kind === "card"
      ? { groupId: rec.id, kind: "card", card: code.code.value }
      : ({ groupId: rec.id, kind: code.kind, text } as ScanIntent);
  // Cards, ticket requests and organizer keys are all handled in the members tab.
  go(
    code.kind === "answer"
      ? { name: "group", id: rec.id }
      : { name: "group", id: rec.id, tab: "members" },
  );
  return null;
}

// ---------------------------------------------------------------------------
// Boot, lock, tab

function flag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

interface LockManagerLike {
  request(
    name: string,
    opts: { ifAvailable?: boolean; steal?: boolean },
    fn: (lock: unknown) => Promise<void> | undefined,
  ): Promise<void>;
}

/** Holds the one-active-tab lock; false when another tab has it. */
function claimTab(force = false): Promise<boolean> {
  const locks = (navigator as { locks?: LockManagerLike }).locks;
  if (!locks) return Promise.resolve(true);
  let steal = force;
  try {
    steal ||= sessionStorage.getItem(TAKEOVER_FLAG) === "1";
    sessionStorage.removeItem(TAKEOVER_FLAG);
  } catch {
    // no storage
  }
  return new Promise((resolve) => {
    locks
      .request("agora-active-tab", steal ? { steal: true } : { ifAvailable: true }, (held) => {
        if (!held) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        return new Promise<void>(() => {}); // held for the life of the tab
      })
      .catch(() => {
        // Another tab took over: stop here, without touching the profile again.
        for (const s of sessions.values()) s.close();
        sessions.clear();
        phase.value = "elsewhere";
        void idb?.end();
        void releaseSync();
      });
  });
}

/** From the "open in another tab" screen: make this tab the active one. */
export function takeOver(): void {
  // An invitation read from the address bar is only in memory: back there for the reload, which
  // takes it out again at once.
  if (route.value.name === "join" && pendingInvite)
    history.replaceState(null, "", `#${inviteFragment(pendingInvite)}`);
  try {
    sessionStorage.setItem(TAKEOVER_FLAG, "1");
  } catch {
    // no storage: the reload asks again
  }
  location.reload();
}

/**
 * The tab in front is the one in use: an inactive tab (another one took over, or it opened
 * while another was active, e.g. from an invitation link) takes over as soon as it is looked
 * at, instead of sitting on "open in another tab", which reads as a frozen page.
 */
function takeOverWhenSeen(): void {
  const maybe = () => {
    if (
      phase.value === "elsewhere" &&
      document.visibilityState === "visible" &&
      document.hasFocus()
    )
      takeOver();
  };
  document.addEventListener("visibilitychange", maybe);
  window.addEventListener("focus", maybe);
}

/**
 * Coming back to the page: after the browser froze it (back-forward cache, a phone that slept,
 * a tab left in the background), its WebSockets may be dead without having said so. Reconnect
 * instead of showing a group that silently stopped updating.
 */
function watchLifecycle(): void {
  let hiddenAt = 0;
  const revive = () => {
    if (!holding()) return;
    diag.reconnects++;
    void restartSessions();
  };
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) revive();
  });
  window.addEventListener("online", revive);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      void idb?.flush();
    } else if (hiddenAt && Date.now() - hiddenAt > 2 * 60_000) revive();
  });
  // Queued writes go out before the page goes away.
  window.addEventListener("pagehide", () => void idb?.flush());
}

export async function boot(): Promise<void> {
  window.addEventListener("hashchange", fromLocation);
  window.addEventListener("popstate", fromLocation);
  startDiagnostics();
  watchLifecycle();
  takeOverWhenSeen();
  // The device lock's Argon2id runs in the worker: half a second of CPU off the page.
  setKdf(workerKdf(argon2Here));
  try {
    // Another tab holds the profile: a tab opened in front (an invitation link, a bookmark)
    // takes over at once; one opened in the background waits until it is looked at.
    let active = await claimTab();
    if (!active && document.visibilityState === "visible" && document.hasFocus())
      active = await claimTab(true);
    if (!active) {
      phase.value = "elsewhere";
      return;
    }
    const blob = await store.loadProfile();
    if (takenOver()) return;
    // What the stored profile is decides, not the flag: a reload between writing the profile
    // and updating the flag must neither show a plain profile as locked nor, worse, read a
    // locked one as empty (and then save that emptiness over it).
    const plain = blob ? parseProfile(blob) : { v: 2 as const, groups: [] };
    if (!plain) {
      locked.value = true;
      phase.value = "locked";
      return;
    }
    if (flag(LOCKED_FLAG)) setFlag(false);
    open(plain);
  } catch {
    phase.value = "error";
  }
}

/** Unlocks with the passphrase; false if it is wrong. Throws if the storage does not answer. */
export async function unlock(pass: string): Promise<boolean> {
  const blob = await store.loadProfile();
  if (!blob) return false;
  try {
    const { data, vk } = await openVault(pass, blob);
    const profile = parseProfile(data);
    if (!profile) return false;
    vaultKey = vk;
    open(profile);
    return true;
  } catch {
    return false;
  }
}

/** The profile, if `blob` is a plain one (null: locked, or not a profile at all). */
function parseProfile(blob: Uint8Array): Profile | null {
  try {
    const p = JSON.parse(fromUtf8(blob)) as { v?: unknown; groups?: unknown };
    if (!p || !Array.isArray(p.groups)) return null;
    // A version 1 profile is plain too, but its groups predate pqbox: start afresh.
    if (p.v === 1) return { v: 2, groups: [] };
    return p.v === 2 ? (p as Profile) : null;
  } catch {
    return null;
  }
}

function setFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(LOCKED_FLAG, "1");
    else localStorage.removeItem(LOCKED_FLAG);
  } catch {
    // no storage: the stored profile's own form tells anyway
  }
}

/** Another tab took the profile, maybe while this one was waiting for the storage or a key. */
export const takenOver = (): boolean => phase.value === "elsewhere";

function open(profile: Profile): void {
  if (takenOver()) return;
  groups.value = profile.groups;
  atRest = profile.sync;
  told = keptText();
  ringCheck = ringChecker();
  // Sessions load and sync in the background: the screens show them as they fill in.
  for (const rec of groups.value) void startSession(rec);
  phase.value = "ready";
  fromLocation();
  // What fails here is tried again after the next change, and said in the settings.
  if (sync.isSetUp())
    void sync
      .load()
      .then(({ getKeep }) => getKeep())
      .catch(() => {});
}

export function startSession(rec: GroupRecord): Promise<GroupSession> {
  // One session per group: two would each hold the record and overwrite each other's changes (an
  // entry password just made, a ticket request).
  sessions.get(rec.id)?.close();
  const s: GroupSession = new GroupSession(
    rec,
    store,
    {
      signal: signalConfig(),
      iceServers: iceServers(),
      relayOnly: settings.value.relayOnly,
      ...(ringCheck ? { ringCheck } : {}),
    },
    {
      onRecord: (r) => {
        const current = sessions.get(rec.id);
        if (current ? current === s : !replacing.has(rec.id)) return updateRecord(r);
      },
    },
  );
  sessions.set(rec.id, s);
  sessionsVersion.value++;
  return s.start().then(() => s);
}

async function updateRecord(rec: GroupRecord): Promise<boolean> {
  if (!groups.value.some((g) => g.id === rec.id)) return false;
  groups.value = groups.value.map((g) => (g.id === rec.id ? rec : g));
  return save().catch(() => false);
}

let saving: Promise<unknown> = Promise.resolve();
/** The profile is being erased: nothing is saved, and no sync reads it. */
let erasing = false;

/**
 * Saves the profile (sealed with the vault key when locked): false when this tab may not write it,
 * or `signal` came first. `undo` takes back what is then not saved, before anything else is: the
 * next save would write it. One failure never blocks the next.
 */
export function save(signal?: AbortSignal, undo?: () => void): Promise<boolean> {
  // Another tab has the profile now: what this one holds may be older.
  const may = () => !takenOver() && !erasing && !signal?.aborted;
  const next = saving.then(async () => {
    const profile: Profile = { v: 2, groups: groups.value, ...(atRest ? { sync: atRest } : {}) };
    try {
      if (!may()) throw new Error();
      const plain = utf8(JSON.stringify(profile));
      await store.saveProfile(vaultKey ? sealVault(vaultKey, plain) : plain, may);
    } catch (err) {
      undo?.();
      if (!may()) return false;
      throw err;
    }
    saveError.value = false;
    // Not for what stays on this device: a vote on its way would show, by when the storage is asked.
    const now = keptText(profile.groups);
    if (now !== told) {
      told = now;
      sync.changed();
    }
    return true;
  });
  saving = next.catch((err) => {
    storageError(err);
    saveError.value = true;
  });
  return next;
}

const notOpen = () => new Error("the groups are not open in this tab");

/** Saves it, or rejects once `undo` took back what was to be saved. */
export async function saved(undo: () => void, signal?: AbortSignal): Promise<void> {
  if (!(await save(signal, undo))) throw notOpen();
}

/** What the sessions queued is on the device once it resolves. */
export const written = async (): Promise<void> => idb?.flush();

/** Once nothing is being saved: what this tab shows is on the device, or was taken back. */
export async function settled(): Promise<void> {
  for (let last: unknown; last !== saving; ) {
    last = saving;
    await last;
  }
}

/** Sets, changes or (null) removes the passphrase; resolves once the profile is rewritten. */
export async function setPassphrase(pass: string | null): Promise<void> {
  const before = vaultKey;
  vaultKey = pass ? await newVaultKey(pass) : null;
  // Not rewritten: go on with the lock as it was, or the next save would change it unannounced.
  await saved(() => {
    vaultKey = before;
  });
  locked.value = pass !== null;
  drafts.write();
  setFlag(pass !== null);
}

// ---------------------------------------------------------------------------
// A storage of the user's own (./sync.ts)

const keptText = (list = groups.value): string => JSON.stringify(list.map(keptOf));

/** The groups are open in this tab; without that, none is shown, which must not read as all left. */
export const holding = (): boolean => phase.value === "ready" && !erasing;

export const syncKey = (): string | undefined => atRest;

export async function keepSyncKey(key: string): Promise<void> {
  const before = atRest;
  atRest = key;
  await saved(() => {
    atRest = before;
  });
}

/** Groups whose record comes from another device (./apply-kept.ts), until their session starts again with it. */
export const replacing = new Set<string>();

// ---------------------------------------------------------------------------
// Groups

/** Keeps a new group. If it cannot be saved it is taken out again, to be tried once more. */
async function addGroup(record: GroupRecord): Promise<void> {
  groups.value = [...groups.value, record];
  await saved(() => {
    groups.value = groups.value.filter((g) => g.id !== record.id);
    sessions.get(record.id)?.close(); // started by a reconnection
    sessions.delete(record.id);
  });
  await written();
  if (!holding()) throw notOpen(); // saved, and another tab goes on from it
  // The keys exist nowhere else: ask the browser not to clear them when it is short of space.
  void navigator.storage?.persist?.().catch(() => {});
}

export async function createGroup(opts: {
  name: string;
  about: string;
  vouches: number;
  organizer: boolean;
  memberName: string;
}): Promise<string> {
  const { record, genesis } = foundGroup({
    ...opts,
    ...(opts.memberName ? { memberName: opts.memberName } : {}),
  });
  const first = await withGenesis(record, genesis, store);
  await settled(); // a save under way would take it along, even if its own is refused
  await addGroup(first);
  await startSession(first);
  return record.id;
}

export async function joinGroup(invite: Invitation, memberName: string): Promise<string> {
  const find = () => groups.value.find((g) => g.genesisId === invite.genesisId);
  const record = joinRecord(invite, memberName || undefined);
  // What is left of a former stay in it, if it could not be removed then, is not this member's.
  await settled();
  if (!find()) await store.forget(record.id);
  await settled();
  const existing = find(); // joined twice, or brought by a sync meanwhile
  if (existing) {
    pendingInvite = null;
    sessions.get(existing.id)?.pinMove(invite.rules);
    return existing.id;
  }
  await addGroup(record);
  pendingInvite = null;
  void startSession(record);
  return record.id;
}

export async function leaveGroup(id: string): Promise<void> {
  await settled();
  sessions.get(id)?.close();
  sessions.delete(id);
  sessionsVersion.value++;
  const rec = groups.value.find((g) => g.id === id);
  groups.value = groups.value.filter((g) => g.id !== id);
  await saved(() => {
    // Still on the device: still in the list, beside what changed there meanwhile.
    if (!rec || groups.value.some((g) => g.id === id)) return;
    groups.value = [...groups.value, rec];
    if (holding()) void startSession(rec);
  });
  await forgetGroup(id);
}

/** What is left on this device of a group that is no longer in the profile. */
export async function forgetGroup(id: string): Promise<void> {
  for (const form of ["poll", "poll-form", "action", "action-form"]) drafts.drop(`${form}:${id}`);
  // Its sealed events cannot be read anymore: failing to remove them must not bring the group back.
  await store.forget(id).catch(storageError);
}

let restarting: Promise<void> | null = null;

/** Restarts every session (network settings changed, or the page came back from sleep). */
export function restartSessions(): Promise<void> {
  // A phone that wakes up says so several times at once (visible again, back online).
  restarting ??= (async () => {
    try {
      for (const s of sessions.values()) s.close();
      sessions.clear();
      // What the old sessions queued is written before the new ones read it back.
      await written();
      if (!holding()) return;
      // Those a sync replaces start once that is saved, or refused: what they made would go with it.
      for (const rec of groups.value) if (!replacing.has(rec.id)) void startSession(rec);
    } finally {
      restarting = null;
    }
  })();
  return restarting;
}

/** Rejects, with nothing erased, when the browser refuses. */
export async function wipeAll(): Promise<void> {
  // First: no sync may take the groups gone from here for groups the user left.
  erasing = true;
  try {
    await settled();
    if (takenOver()) throw new Error("another tab has the groups");
    for (const s of sessions.values()) s.close();
    sessions.clear();
    await store.wipe(() => !takenOver());
  } catch (err) {
    erasing = false;
    // Locked, this tab holds nothing to go on with.
    if (phase.value === "ready") {
      for (const rec of groups.value) void startSession(rec);
      void save().catch(() => {});
    }
    throw err;
  }
  groups.value = [];
  // Sealed under a key that went with the profile: what cannot be erased now cannot be read either,
  // and is erased before a storage is used again (./sync.ts).
  await Promise.race([
    sync.forget().catch(storageError),
    new Promise((r) => setTimeout(r, 10_000)),
  ]);
  // Only agora's own keys: an origin can hold other sites, as maxgfr.github.io did.
  try {
    forgetOwnKeys(localStorage);
    forgetOwnKeys(sessionStorage);
  } catch {
    // nothing kept
  }
  location.replace(location.pathname);
}
