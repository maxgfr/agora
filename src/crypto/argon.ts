/**
 * Argon2id for the device lock, from pqbox (`passwordDeriveKey`, which checks the costs against
 * its limits before allocating anything): the lock's key is derived from the passphrase and a
 * salt stored with the locked data.
 *
 * The costs are pqbox's defaults (64 MiB, 3 passes, 1 lane), fixed by the lock's format version
 * (see ./vault.ts). They run in the crypto worker, so a second or two on a phone does not freeze
 * the page.
 */
import { passwordDeriveKey, passwordGenerateSalt } from "pqbox";
import { type Bytes, bytes, utf8 } from "../lib/bytes";

export interface ArgonParams {
  /** Memory, in KiB. */
  mCost: number;
  /** Passes. */
  tCost: number;
  /** Lanes. */
  pCost: number;
}

/** The costs of lock version 0x02: pqbox's defaults. */
export const ARGON: Readonly<ArgonParams> = Object.freeze({ mCost: 64 * 1024, tCost: 3, pCost: 1 });

/** The passphrase as Argon2id reads it (NFKC, UTF-8). */
export const passphraseBytes = (passphrase: string): Bytes => utf8(passphrase.normalize("NFKC"));

/** A fresh 16-byte salt (pqbox, from the OS CSPRNG). */
export const newSalt = (): Bytes => bytes(passwordGenerateSalt());

/** Argon2id, blocking (in the worker, or here when no worker is available): a 32-byte key. */
export function argon2Key(pass: Uint8Array, salt: Uint8Array, params: ArgonParams): Bytes {
  const { mCost, tCost, pCost } = params;
  return bytes(passwordDeriveKey(pass, salt, { mCost, tCost, pCost, length: 32 }));
}

/** Argon2id on this thread (the fallback when the worker is unavailable). */
export async function argon2Here(
  passphrase: string,
  salt: Uint8Array,
  params: ArgonParams,
): Promise<Bytes> {
  const pass = passphraseBytes(passphrase);
  try {
    return argon2Key(pass, salt, params);
  } finally {
    pass.fill(0);
  }
}
