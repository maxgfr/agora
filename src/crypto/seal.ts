/**
 * Symmetric layer and boxes, on pqbox (https://github.com/maxgfr/pqbox).
 *
 * A group is a 32-byte secret carried in the #fragment of its invitation link
 * (never sent to a server). From it come (HKDF-SHA-256):
 *
 *  - `groupId`: names the group inside signatures and tickets;
 *  - `topic`: the opaque tag relays index the group's events under (and
 *    `signalTopic`, where its devices meet for peer-to-peer links);
 *  - the link key: encrypts the group's events until a rekey replaces it.
 *
 * Every event is a pqbox AEAD ciphertext (XChaCha20-Poly1305, random nonce)
 * over a padded plaintext, prefixed by the id of the key that sealed it, so
 * readers holding several keys (one per rekey) pick the right one.
 *
 * Boxes seal a new key (or a vouch request) to one member's pqbox KEM key: a
 * `pqbox-max` sealed box (ML-KEM-1024 + ECDH P-384 hybrid KEM, HKDF-SHA-256,
 * XChaCha20-Poly1305), so a box recorded today stays closed to a future
 * quantum computer.
 */
import {
  decrypt,
  encrypt,
  hkdfSha256,
  kemKeygen,
  open as openBox,
  seal as sealBox,
  sha256,
} from "pqbox";
import {
  type Bytes,
  bytes,
  concat,
  equalBytes,
  fromHex,
  readU32,
  toHex,
  u32,
  utf8,
} from "../lib/bytes";

export const VERSION = 2;
export const KEY_ID_LEN = 8;
const HEADER_LEN = 1 + KEY_ID_LEN;
/** pqbox AEAD overhead: its 6-byte header, a 24-byte nonce and a 16-byte tag. */
const AEAD_OVERHEAD = 6 + 24 + 16;
/** Largest plaintext an event may carry (a vote over 1000 members is about 32 KiB). */
export const MAX_PLAINTEXT = 96 * 1024;
/** A serialized `pqbox-max` KEM public key, header included. */
export const BOX_KEY_LEN = 1671;

const derive = (ikm: Uint8Array, info: string, length = 32) =>
  bytes(hkdfSha256(ikm, { info: utf8(info), length }));

export interface GroupKeys {
  secret: Bytes;
  groupId: Bytes;
  topic: Bytes;
  /** Where the group's devices meet to open peer-to-peer links. */
  signalTopic: Bytes;
  linkKey: Bytes;
}

export function groupKeys(secret: Uint8Array): GroupKeys {
  if (secret.length !== 32) throw new Error("group secret must be 32 bytes");
  return {
    secret: Uint8Array.from(secret),
    groupId: derive(secret, "agora/v2/group-id", 16),
    topic: derive(secret, "agora/v2/topic"),
    signalTopic: derive(secret, "agora/v2/signal-topic"),
    linkKey: derive(secret, "agora/v2/link-key"),
  };
}

/** SHA-256 (pqbox). */
export function digest(data: Uint8Array): Bytes {
  return bytes(sha256(data));
}

export function keyId(key: Uint8Array): string {
  return toHex(digest(concat(utf8("agora/v2/key-id"), key)).subarray(0, KEY_ID_LEN));
}

/**
 * Pads to the next power of two (at least 256 bytes), so sizes only leak a bucket.
 * Layout: u32 length ‖ data ‖ zeros.
 */
export function pad(data: Uint8Array): Bytes {
  let size = 256;
  while (size < data.length + 4) size *= 2;
  const out = new Uint8Array(size);
  out.set(u32(data.length), 0);
  out.set(data, 4);
  return out;
}

export function unpad(padded: Uint8Array): Bytes {
  if (padded.length < 4) throw new Error("bad padding");
  const len = readU32(padded, 0);
  if (len > padded.length - 4) throw new Error("bad padding");
  for (let i = 4 + len; i < padded.length; i++) if (padded[i] !== 0) throw new Error("bad padding");
  return padded.slice(4, 4 + len);
}

function envelopeHeader(kid: Uint8Array): Bytes {
  const header = new Uint8Array(HEADER_LEN);
  header[0] = VERSION;
  header.set(kid, 1);
  return header;
}

/** Layout: version ‖ key id (8) ‖ pqbox AEAD(key, pad(plaintext), aad = version ‖ key id ‖ groupId). */
export function seal(key: Uint8Array, groupId: Uint8Array, plaintext: Uint8Array): Bytes {
  if (plaintext.length > MAX_PLAINTEXT) throw new Error("event too large");
  const header = envelopeHeader(fromHex(keyId(key)));
  const ct = encrypt(key, pad(plaintext), { aad: concat(header, groupId) });
  return concat(header, ct);
}

/** Opens a sealed event with whichever of `keys` (by key id) sealed it; throws otherwise. */
export function open(
  keys: ReadonlyMap<string, Uint8Array>,
  groupId: Uint8Array,
  sealed: Uint8Array,
): Bytes {
  if (sealed.length < HEADER_LEN + AEAD_OVERHEAD || sealed[0] !== VERSION)
    throw new Error("bad envelope");
  const header = sealed.subarray(0, HEADER_LEN);
  const key = keys.get(toHex(header.subarray(1)));
  if (!key) throw new Error("unknown key");
  const padded = decrypt(key, sealed.subarray(HEADER_LEN), { aad: concat(header, groupId) });
  return unpad(padded);
}

/** The key id an envelope claims (to tell "not for us yet" from "garbage"). */
export function envelopeKeyId(sealed: Uint8Array): string | null {
  if (sealed.length < HEADER_LEN || sealed[0] !== VERSION) return null;
  return toHex(sealed.subarray(1, HEADER_LEN));
}

// ---------------------------------------------------------------------------
// Boxes: a key sealed to one member's pqbox KEM public key.

export interface BoxKeyPair {
  /** Serialized `pqbox-max` KEM secret key. */
  secret: Bytes;
  /** Serialized `pqbox-max` KEM public key ({@link BOX_KEY_LEN} bytes). */
  pub: Bytes;
}

export function boxKeyPair(): BoxKeyPair {
  const { publicKey, secretKey } = kemKeygen("pqbox-max");
  return { secret: bytes(secretKey), pub: bytes(publicKey) };
}

/** Whether `pub` is a well-formed `pqbox-max` KEM public key (pqbox parses it). */
export function isBoxKey(pub: Uint8Array): boolean {
  if (pub.length !== BOX_KEY_LEN) return false;
  try {
    // Validate the recipient through the default sealed-box API, not raw KEM.
    sealBox(pub, new Uint8Array());
    return true;
  } catch {
    return false;
  }
}

/** What binds a box to its use: SHA-256 of the context, sealed in front of the data. */
const contextDigest = (context: Uint8Array) =>
  digest(concat(utf8("agora/v2/box-context"), context));

/**
 * A pqbox sealed box to `toPub`. pqbox boxes carry no associated data, so the context (group,
 * purpose, key id) is bound by sealing its digest with the data and checking it on opening.
 */
export function boxSeal(toPub: Uint8Array, data: Uint8Array, context: Uint8Array): Bytes {
  return bytes(sealBox(toPub, concat(contextDigest(context), data)));
}

/** Opens a box; null if it is not for this key, was tampered with, or has another context. */
export function boxOpen(secret: Uint8Array, box: Uint8Array, context: Uint8Array): Bytes | null {
  let plain: Uint8Array;
  try {
    plain = openBox(secret, box);
  } catch {
    return null;
  }
  if (plain.length < 32 || !equalBytes(plain.subarray(0, 32), contextDigest(context))) return null;
  return plain.slice(32);
}
