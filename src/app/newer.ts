/**
 * Profiles saved by a newer version of agora. For a few hours a release saved
 * profiles in a format this version cannot read (version 2, on pqbox). This
 * version must leave such a profile untouched: never open it as empty (the
 * next save would overwrite it), never take its lock for a wrong passphrase
 * (the "forgot the passphrase" box would offer to erase it).
 */
import { fromUtf8 } from "../lib/bytes";

/** pqbox's AEAD header: "PQB", format version 2, the XChaCha20-Poly1305 suite, kind 1. */
const PQBOX_AEAD = [0x50, 0x51, 0x42, 0x02, 0x31, 0x01];
const SALT_LEN = 16;

const startsAt = (blob: Uint8Array, at: number, prefix: number[]): boolean =>
  blob.length >= at + prefix.length && prefix.every((b, i) => blob[at + i] === b);

/**
 * True if `blob` is a profile saved by a newer version: plain JSON whose version is above 1 and
 * that holds groups, or a lock sealed with pqbox (salt ‖ AEAD, or 0x02 ‖ salt ‖ AEAD). A lock
 * of this version starts with a random salt and nonce, which match pqbox's header by chance
 * with odds of 2^-48 at worst.
 */
export function isNewerProfile(blob: Uint8Array): boolean {
  if (startsAt(blob, SALT_LEN, PQBOX_AEAD)) return true;
  if (blob[0] === 0x02 && startsAt(blob, 1 + SALT_LEN, PQBOX_AEAD)) return true;
  try {
    const p = JSON.parse(fromUtf8(blob)) as { v?: unknown; groups?: unknown } | null;
    // A newer profile without any group holds nothing to lose: this version may start afresh.
    return (
      !!p && typeof p.v === "number" && p.v > 1 && Array.isArray(p.groups) && p.groups.length > 0
    );
  } catch {
    return false;
  }
}

/** True if `blob` is a newer profile with no group (this version may replace it). */
export function isEmptyNewerProfile(blob: Uint8Array): boolean {
  try {
    const p = JSON.parse(fromUtf8(blob)) as { v?: unknown; groups?: unknown } | null;
    return !!p && typeof p.v === "number" && p.v > 1 && Array.isArray(p.groups) && !p.groups.length;
  } catch {
    return false;
  }
}
