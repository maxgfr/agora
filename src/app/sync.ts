/**
 * The groups and their keys on a storage of the user's own (GitHub, GitLab, Codeberg, S3, WebDAV, a
 * folder) or in a file, with localkeep, which seals them with pqbox under a key made on the device
 * (the setup code) or under a passphrase. See ../model/kept.ts for what never leaves.
 *
 * What localkeep stores in this browser is sealed under a key kept in the profile: under the device
 * lock when there is one, and as readable as the keys beside it otherwise.
 */
import { type Adapter, createKeep, type Keep, KeepError } from "localkeep";
import { fromB64u, randomBytes, toB64u } from "../lib/bytes";
import { type KeptRecord, keptOf } from "../model/kept";
import { mergeKept, readKept } from "../model/kept-merge";
import { applyKept } from "./apply-kept";
import { groups, holding, keepSyncKey, settled, syncKey } from "./state";
import { sync } from "./sync-switch";

export { mountPanel } from "localkeep/panel";
export { PANEL } from "./sync-messages";

const GROUP = "group/";
const idOf = (key: string) => key.slice(GROUP.length);
/** Later than any date: the first of two members of one group is kept as the most recent. */
const NEVER = 4e15;

/** Locked, erased, or in another tab. */
function mustHold(): void {
  if (!holding()) throw new KeepError("stopped", "the groups are not open in this tab");
}

/** What came and this version cannot open. For one sync: the next one may bring what it can. */
const refused = new Set<string>();

export const adapter: Adapter = {
  app: "agora",
  schema: 1,
  // `applyKept` compares and replaces in one turn, and the profile is written whole or not at all.
  atomic: true,
  // One that was refused is not there, and was not deleted.
  owns: (key) => (refused.has(key) ? undefined : key.startsWith(GROUP)),
  skip: (key) => refused.has(key),
  // One that is not here any more has no name: by when it was joined.
  label: (key, value) =>
    groups.value.find((g) => GROUP + g.id === key)?.name ||
    new Date((value as KeptRecord).joinedAt).toLocaleDateString(),
  date: (_key, value) => NEVER - Math.min((value as KeptRecord).joinedAt, NEVER),
  merge: (_key, base, mine, theirs) =>
    mergeKept(base as KeptRecord | undefined, mine as KeptRecord, theirs as KeptRecord),
  async read() {
    // A change that the browser then refuses to save is taken back: it was none.
    await settled();
    mustHold();
    return new Map(groups.value.map((g) => [GROUP + g.id, keptOf(g)]));
  },
  async apply({ put, remove, expected, signal }) {
    await settled();
    mustHold();
    const next = new Map<string, KeptRecord | null>(remove.map((key) => [idOf(key), null]));
    for (const [key, value] of put) {
      const record = key.startsWith(GROUP) ? readKept(idOf(key), value) : null;
      if (record) next.set(idOf(key), record);
      else refused.add(key);
    }
    if (signal?.aborted) throw new KeepError("stopped");
    const before = new Map([...expected].map(([key, value]) => [idOf(key), value as KeptRecord]));
    try {
      return await applyKept(next, before, signal);
    } catch (err) {
      throw signal?.aborted ? new KeepError("stopped") : err;
    }
  },
};

/** Erases what localkeep keeps here, without its key: it need not be read. */
async function forgetAll(): Promise<void> {
  const made = createKeep({ adapter });
  await made.forget();
  await made.close();
}

async function makeKeep(): Promise<Keep> {
  mustHold();
  let key = syncKey();
  if (!key) {
    // Lost with a profile: so is what it sealed. Forgotten, then set up again.
    await forgetAll();
    mustHold();
    key = toB64u(randomBytes(32));
    await keepSyncKey(key);
  }
  const raw = fromB64u(key);
  // The one key that is not pqbox's to hold: localkeep takes it as the browser's own.
  const atRest = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  raw.fill(0);
  mustHold();
  const keep = createKeep({
    adapter,
    atRest,
    // Each return to the app would be seen by the storage, beside the votes that relays see.
    quiet: true,
    // The app's page itself may only talk to relays: a frame with a policy of its own does it.
    courier: new URL("./localkeep.html", location.href),
  });
  keep.subscribe(({ syncing }) => {
    if (!syncing) refused.clear();
  });
  return keep;
}

let current: Promise<Keep> | undefined;

/** One per tab, while the groups are open in it; rejects otherwise. */
export function getKeep(): Promise<Keep> {
  if (current) return current;
  const making = makeKeep().catch((err: unknown) => {
    if (current === making) current = undefined;
    throw err;
  });
  current = making;
  return making;
}

export async function closeKeep(): Promise<void> {
  const closing = current;
  current = undefined;
  await (await closing?.catch(() => undefined))?.close({ now: true });
}

/** What ./sync-switch.ts needs of it, whether the groups are open or not. */
export const keep = {
  changed(): void {
    // This part may have been looked at, and nothing set up.
    if (!current && !sync.isSetUp()) return;
    getKeep()
      .then((made) => made.changed())
      .catch(() => {}); // sent after the next change, and said in the settings
  },
  async forget(): Promise<void> {
    // First: it stops what runs, here and in every tab, where closing waits for a setup to end.
    await forgetAll();
    await closeKeep();
  },
};
