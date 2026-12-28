/**
 * Whether the groups are also kept on a storage of the user's own (./sync.ts, localkeep). Nothing of
 * it is loaded, and nothing is sent, until that is set up or asked for in the settings.
 */
import { syncSwitch } from "localkeep/switch";

let loaded: typeof import("./sync") | undefined;

export const sync = syncSwitch("agora", async () => {
  loaded = await import("./sync");
  return loaded;
});

/** This tab does not hold the profile any more. */
export const releaseSync = (): Promise<void> => loaded?.closeKeep() ?? Promise.resolve();
