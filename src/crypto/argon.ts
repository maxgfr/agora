/**
 * Argon2id for the device lock (19 MiB, 2 passes, OWASP's floor), kept apart from pqbox so the
 * crypto worker that runs it does not have to load pqbox's WebAssembly.
 *
 * Argon2id comes from `@noble/hashes`: pqbox exposes Argon2id only as PHC password hashing and
 * verification, not as a key derivation (password + stored salt -> key), which the lock needs.
 */
import { argon2id, argon2idAsync } from "@noble/hashes/argon2.js";
import { type Bytes, utf8 } from "../lib/bytes";

export const ARGON = { t: 2, m: 19 * 1024, p: 1 } as const;

/** The passphrase as Argon2id reads it (NFKC, UTF-8). */
export const passphraseBytes = (passphrase: string): Bytes => utf8(passphrase.normalize("NFKC"));

/** Argon2id, blocking (the worker). */
export function argon2Key(pass: Uint8Array, salt: Uint8Array): Bytes {
  return argon2id(pass, salt, { ...ARGON, dkLen: 32 }) as Bytes;
}

/** Argon2id on this thread, yielding as it goes (the fallback when the worker is unavailable). */
export async function argon2Here(passphrase: string, salt: Uint8Array): Promise<Bytes> {
  return (await argon2idAsync(passphraseBytes(passphrase), salt, {
    ...ARGON,
    dkLen: 32,
  })) as Bytes;
}
