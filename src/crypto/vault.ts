/**
 * Optional passphrase lock for what this device keeps (group secrets, member
 * keys, organizer keys): pqbox derives a key with Argon2id (see ./argon.ts)
 * and encrypts with it (XChaCha20-Poly1305, random nonce). Without a passphrase
 * the same data sits in IndexedDB unencrypted, readable by anyone with the
 * device.
 *
 * Argon2id runs once, when the lock is set or opened; the derived key (and its
 * salt) then seals every later save, which would otherwise cost a second or
 * two of CPU on a phone each time.
 *
 * Layout:
 *
 *   version (0x02) ‖ salt (16) ‖ pqbox AEAD(key, data, aad = "agora/v2/vault" ‖ version ‖ salt)
 *
 * The Argon2id costs are constants of the version, never read from the stored
 * data (a tampered lock cannot pick them): version 0x02 is pqbox's defaults,
 * 64 MiB, 3 passes, 1 lane. Raising them means a new version byte.
 */
import { decrypt, encrypt } from "pqbox";
import { type Bytes, bytes, concat, utf8 } from "../lib/bytes";
import { ARGON, type ArgonParams, argon2Here, newSalt } from "./argon";

export { ARGON, type ArgonParams, argon2Here } from "./argon";

export const VAULT_VERSION = 2;
/** The Argon2id costs of each lock version. */
const COSTS: Readonly<Record<number, Readonly<ArgonParams>>> = { [VAULT_VERSION]: ARGON };
const SALT_LEN = 16;
const HEADER_LEN = 1 + SALT_LEN;
/** pqbox AEAD overhead: its 6-byte header, a 24-byte nonce and a 16-byte tag. */
const AEAD_OVERHEAD = 6 + 24 + 16;
const DOMAIN = utf8("agora/v2/vault");

export interface VaultKey {
  salt: Bytes;
  key: Bytes;
}

export type Kdf = (passphrase: string, salt: Uint8Array, params: ArgonParams) => Promise<Bytes>;

let derive: Kdf = argon2Here;

/** Where Argon2id runs (the page sets its worker; tests keep this thread). */
export function setKdf(kdf: Kdf): void {
  derive = kdf;
}

/** A key for a new lock (fresh salt, the current version's costs). */
export async function newVaultKey(passphrase: string): Promise<VaultKey> {
  const salt = newSalt();
  return { salt, key: await derive(passphrase, salt, ARGON) };
}

const header = (salt: Uint8Array): Bytes => concat(new Uint8Array([VAULT_VERSION]), salt);

export function sealVault(vk: VaultKey, data: Uint8Array): Bytes {
  const head = header(vk.salt);
  return concat(head, encrypt(vk.key, data, { aad: concat(DOMAIN, head) }));
}

/** Opens a locked blob; throws on an unknown version, a wrong passphrase or tampered data. */
export async function openVault(
  passphrase: string,
  blob: Uint8Array,
): Promise<{ data: Bytes; vk: VaultKey }> {
  const costs = COSTS[blob[0] ?? -1];
  if (!costs || blob.length < HEADER_LEN + AEAD_OVERHEAD) throw new Error("not a lock");
  const head = blob.slice(0, HEADER_LEN);
  const salt = head.slice(1);
  const key = await derive(passphrase, salt, costs);
  const data = bytes(decrypt(key, blob.subarray(HEADER_LEN), { aad: concat(DOMAIN, head) }));
  return { data, vk: { salt, key } };
}

export async function lock(passphrase: string, data: Uint8Array): Promise<Bytes> {
  return sealVault(await newVaultKey(passphrase), data);
}

export async function unlock(passphrase: string, blob: Uint8Array): Promise<Bytes> {
  return (await openVault(passphrase, blob)).data;
}
