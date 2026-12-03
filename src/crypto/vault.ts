/**
 * Optional passphrase lock for what this device keeps (group secrets, member
 * keys, organizer keys): Argon2id (see ./argon.ts) derives a key, and pqbox
 * encrypts with it (XChaCha20-Poly1305, random nonce). Without a passphrase
 * the same data sits in IndexedDB unencrypted, readable by anyone with the
 * device.
 *
 * Argon2id runs once, when the lock is set or opened; the derived key (and its
 * salt) then seals every later save, which would otherwise cost a second of
 * CPU on a phone each time.
 */
import { decrypt, encrypt } from "pqbox";
import { type Bytes, bytes, concat, randomBytes, utf8 } from "../lib/bytes";
import { argon2Here } from "./argon";

export { ARGON, argon2Here } from "./argon";

const SALT_LEN = 16;
/** pqbox AEAD overhead: its 6-byte header, a 24-byte nonce and a 16-byte tag. */
const AEAD_OVERHEAD = 6 + 24 + 16;
const DOMAIN = utf8("agora/v2/vault");

export interface VaultKey {
  salt: Bytes;
  key: Bytes;
}

let derive = argon2Here;

/** Where Argon2id runs (the page sets its worker; tests keep this thread). */
export function setKdf(kdf: (passphrase: string, salt: Uint8Array) => Promise<Bytes>): void {
  derive = kdf;
}

/** A key for a new lock (fresh salt). */
export async function newVaultKey(passphrase: string): Promise<VaultKey> {
  const salt = randomBytes(SALT_LEN);
  return { salt, key: await derive(passphrase, salt) };
}

/** Layout: salt ‖ pqbox AEAD(key, data, aad = "agora/v2/vault" ‖ salt). */
export function sealVault(vk: VaultKey, data: Uint8Array): Bytes {
  return concat(vk.salt, encrypt(vk.key, data, { aad: concat(DOMAIN, vk.salt) }));
}

/** Opens a locked blob; throws on a wrong passphrase or tampered data. */
export async function openVault(
  passphrase: string,
  blob: Uint8Array,
): Promise<{ data: Bytes; vk: VaultKey }> {
  if (blob.length < SALT_LEN + AEAD_OVERHEAD) throw new Error("vault too short");
  const salt = blob.slice(0, SALT_LEN);
  const key = await derive(passphrase, salt);
  const data = bytes(decrypt(key, blob.subarray(SALT_LEN), { aad: concat(DOMAIN, salt) }));
  return { data, vk: { salt, key } };
}

export async function lock(passphrase: string, data: Uint8Array): Promise<Bytes> {
  return sealVault(await newVaultKey(passphrase), data);
}

export async function unlock(passphrase: string, blob: Uint8Array): Promise<Bytes> {
  return (await openVault(passphrase, blob)).data;
}
