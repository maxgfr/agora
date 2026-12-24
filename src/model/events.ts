/**
 * The events a group is made of, as they are once opened. Each is a JSON
 * object; binary fields are base64url. See PROTOCOL.md for the full spec.
 *
 *  genesis  the founder creates the group: its name and admission policy
 *  request  a newcomer asks one member (named by them) to vouch, boxed to that member
 *  vouch    a member vouches for a newcomer's card (scanned in person or pasted)
 *  passes   an organizer's batch of one-time entry passwords (their public keys only)
 *  admit    a newcomer's keys, with k vouches, a blind ticket, or an entry password
 *  poll     a question, signed anonymously by a member over a frozen ring
 *  vote     a choice, ring-signed under the poll's tag (one image per member)
 *  action   a collective action: it is on once `threshold` members pledge
 *  pledge   an anonymous "I'm in" (or a withdrawal) under the action's tag
 *  key      a new group key (or a known one) boxed to members' pqbox KEM keys
 *  rules    the founder proposes to move an older group to the second membership rules
 *  agree    a member's device takes that move: it knows the second rules, and holds the same roster
 *  witness  a member's device saw a motion pass, or such a move agreed to by everyone it lists
 *
 * Membership has two sets of rules (see PROTOCOL.md, "Folding"). A group's genesis says which:
 * `genesis` the first, `genesis/2` the second. A `rules` event every member agreed to moves an
 * older group to the second.
 *
 * Every signature covers the group id and the canonical JSON of the event
 * without its `sig`, so nothing can be replayed into another group.
 */
import { BOX_KEY_LEN, digest } from "../crypto/seal";
import { type Bytes, concat, equalBytes, fromB64u, toB64u, toHex, utf8 } from "../lib/bytes";

export const MAX_MEMBERS = 256;
export const MAX_OPTIONS = 20;
export const MAX_TEXT = 2000;
export const MAX_NAME = 64;
/**
 * Recipients per key event. A pqbox box of a group key is about 1.8 KB (2.4 KB in JSON): a
 * rekey for a large group is split into several key events, each under 32 KiB once padded.
 */
export const MAX_KEY_BOXES = 12;
/** Largest request box: the newcomer's card plus the pqbox sealed-box overhead (1,711 bytes). */
const MAX_REQUEST_BOX = 4096;
/** How far ahead of a poll's own clock the admissions it relies on may be. */
export const SKEW_MS = 5 * 60_000;
/** Motions an event may say it has seen. */
export const MAX_SEEN = 256;
/** Excluded members a key event may name. */
export const MAX_OUT = 1024;
/** Earlier keys a member may be given at once. */
export const MAX_PAST = 64;
/** Under the second rules, one member's word is never enough once there are two. */
export const MIN_VOUCHES = 2;
/**
 * Most vouches a new group may ask for. While it has fewer members, each of them names all of them in
 * a vouch, and the admission holds every vouch: from 45 on it no longer fits in an event
 * (`MAX_PLAINTEXT`), even before anyone is excluded. Groups made with more are still read.
 */
export const MAX_VOUCHES = 30;

/**
 * A member's card, small enough for a QR code. The member's pqbox KEM public key (1,671 bytes)
 * is too large for one, so the card carries its SHA-256; the key itself is published in the
 * member's genesis or admission (`boxKey`), checked against the digest.
 */
export interface MemberCard {
  /** ristretto255 public key (voting and signing). */
  key: string;
  /** SHA-256 of the member's pqbox KEM public key (where group keys are boxed to). */
  box: string;
  /** A pseudonym; omitted by members admitted with a ticket. */
  name?: string;
}

export interface Policy {
  /** Vouches a newcomer needs (capped by the roster size); 0 turns vouching off. */
  vouches: number;
  /** Organizers' BLS public keys whose blind tickets admit a member. */
  issuers: string[];
}

export interface Genesis {
  /** `genesis/2`: the second membership rules (a client that only knows the first reads nothing). */
  t: "genesis" | "genesis/2";
  ts: number;
  name: string;
  about: string;
  policy: Policy;
  founder: MemberCard;
  /** The founder's pqbox KEM public key (its SHA-256 is `founder.box`). */
  boxKey: string;
  sig: string;
}

export interface Vouch {
  by: string;
  sig: string;
  /** Second rules: the motions to exclude the voucher knew of, sorted ids. Signed. */
  seen?: string[];
  /**
   * Second rules, only while the group has fewer members than an admission needs vouches: every
   * member there was, sorted. All of them have to vouch, each naming the same list. Signed.
   */
  of?: string[];
  /** Second rules: given by the voucher's device, not by the voucher. It never lets in alone. */
  auto?: true;
}

/**
 * The founder proposes to move a group made under the first rules to the second. It fixes the
 * roster the second rules start from: nothing dated earlier can change it anymore. It means
 * nothing until the device of every member it lists agreed (see ./move.ts).
 */
export interface RulesEvent {
  t: "rules";
  ts: number;
  rules: 2;
  /** Sorted, unique keys of the members at that point. */
  members: string[];
  /** Members excluded before that point, sorted by key. */
  excluded: { key: string; at: number }[];
  /** The founder's proposal before this one, which this one stands for. */
  replaces?: string;
  /** The founder's key. */
  by: string;
  sig: string;
}

/**
 * A member's device takes the founder's move, because it holds the same members and exclusions.
 * Older versions of the app cannot sign one, so a group never moves while a member runs one.
 */
export interface AgreeEvent {
  t: "agree";
  ts: number;
  /** The `rules` event. */
  rules: string;
  by: string;
  sig: string;
}

/**
 * A member's device saw a result: a motion to exclude that passed, or a move everyone agreed to.
 * Once the devices of more than half of those it concerns say so, what arrives later cannot change
 * it. A device does this by itself, whatever its member voted.
 */
export interface WitnessEvent {
  t: "witness";
  ts: number;
  /** The motion (a poll) or the move (a `rules` event). */
  of: string;
  by: string;
  sig: string;
}

/**
 * A newcomer asks a member to vouch for them. The card is boxed to that member's pqbox KEM key:
 * other holders of the invitation see neither who asks nor whom. `sig` is the newcomer's
 * Schnorr signature (pop domain), checked by the recipient once the box is open.
 */
export interface RequestEvent {
  t: "request";
  ts: number;
  /** The recipient's card `box` (the SHA-256 of their pqbox KEM public key). */
  to: string;
  /** boxSeal(to, JSON of {card}) under `requestContext`. */
  box: string;
  sig: string;
}

/** A vouch published to the group, so the newcomer's device picks it up by itself. */
export interface VouchEvent {
  t: "vouch";
  ts: number;
  for: MemberCard;
  by: string;
  /** The vouch signature (over `vouchMessage`), the same one an admission carries. */
  sig: string;
  seen?: string[];
  of?: string[];
  auto?: true;
}

/**
 * One-time entry passwords, made by an organizer. Each password derives a ristretto key; only
 * the public keys are published, signed by the organizer. A newcomer proves they hold one of
 * them with a linkable ring signature over the batch: the key image spends that password, and
 * the organizer, who knows whom they gave which password, cannot tell which one was used.
 */
export interface PassBatch {
  t: "passes";
  ts: number;
  /** The organizer's BLS public key (one of the policy's issuers). */
  issuer: string;
  /** Sorted, unique public keys of the passwords. */
  keys: string[];
  nonce: string;
  /** The organizer's BLS signature over the event. */
  sig: string;
}

export interface Admit {
  t: "admit";
  ts: number;
  member: MemberCard;
  /** The newcomer's pqbox KEM public key (its SHA-256 is `member.box`). */
  boxKey: string;
  vouches: Vouch[];
  ticket?: { issuer: string; sig: string };
  /** An entry password: its batch, and a ring signature over the batch's keys. */
  pass?: { batch: string; sig: string };
  /** Second rules: the motions to exclude the newcomer knew of, sorted ids. */
  seen?: string[];
  sig: string;
}

export interface Poll {
  t: "poll";
  ts: number;
  q: string;
  options: string[];
  multi: boolean;
  closes: number;
  /** Members allowed to vote: sorted, unique ristretto keys. */
  ring: string[];
  nonce: string;
  /** A motion to exclude this member key: option 0 is "yes". */
  exclude?: string;
  /** Second rules, motions only: the other motions its author knew of, sorted ids. */
  seen?: string[];
  sig: string;
}

export interface Vote {
  t: "vote";
  ts: number;
  poll: string;
  choice: number[];
  /** A later vote with a higher seq replaces an earlier one (changing one's mind). */
  seq: number;
  sig: string;
}

export interface Action {
  t: "action";
  ts: number;
  title: string;
  details: string;
  threshold: number;
  closes: number;
  ring: string[];
  nonce: string;
  sig: string;
}

export interface Pledge {
  t: "pledge";
  ts: number;
  action: string;
  on: boolean;
  seq: number;
  sig: string;
}

export interface KeyBox {
  /** The recipient's card `box`. */
  to: string;
  /** A pqbox sealed box of the key, to the recipient's pqbox KEM public key. */
  box: string;
}

/** Keys the group wrote with before, for a member who was never given them. */
export interface PastKeys {
  /** The recipient's card `box`. */
  to: string;
  kids: string[];
  /** A pqbox sealed box of those keys, one after the other. */
  box: string;
}

export interface KeyEvent {
  t: "key";
  ts: number;
  by: string;
  kid: string;
  boxes: KeyBox[];
  /**
   * Everyone its author knew to be excluded (sorted keys): the key was not for them. This, and
   * not the date, tells a key made after an exclusion. Older versions do not write it.
   */
  out?: string[];
  /**
   * For someone who came in since: earlier keys, without which they could not read the motions
   * that say who is excluded. Older versions neither write nor read it.
   */
  past?: PastKeys[];
  sig: string;
}

export type AgoraEvent =
  | Genesis
  | RequestEvent
  | PassBatch
  | VouchEvent
  | Admit
  | Poll
  | Vote
  | Action
  | Pledge
  | KeyEvent
  | RulesEvent
  | AgreeEvent
  | WitnessEvent;
export type EventType = AgoraEvent["t"];

/** Events readable by anyone holding the invitation (so newcomers can join). */
export const CONTROL: ReadonlySet<EventType> = new Set([
  "genesis",
  "genesis/2",
  "rules",
  "agree",
  "witness",
  "request",
  "passes",
  "vouch",
  "admit",
  "key",
]);

// ---------------------------------------------------------------------------
// Canonical form, ids and signed messages

/** JSON with object keys sorted, `undefined` dropped: one event, one byte string. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

/** An event's id: 16 bytes of the hash of its canonical form, signature included. */
export function eventId(ev: AgoraEvent): string {
  return toHex(digest(utf8(canonical(ev))).subarray(0, 16));
}

/** What a signature on `ev` covers. */
export function signedMessage(groupId: Uint8Array, ev: AgoraEvent): Bytes {
  const { sig: _sig, ...body } = ev;
  return digest(concat(utf8("agora/v2/event"), groupId, utf8(canonical(body))));
}

/**
 * What a voucher signs: the newcomer's keys and name, in this group. Under the second rules, also
 * what the voucher knew: the motions seen, and the whole roster while it is that small.
 */
export function vouchMessage(
  groupId: Uint8Array,
  card: MemberCard,
  known: { seen?: string[]; of?: string[]; auto?: true } = {},
): Bytes {
  if (known.seen !== undefined)
    return digest(
      concat(
        utf8("agora/v3/vouch"),
        groupId,
        fromB64u(card.key),
        fromB64u(card.box),
        utf8(card.name ?? ""),
        utf8(canonical({ auto: known.auto, of: known.of, seen: known.seen })),
      ),
    );
  return digest(
    concat(
      utf8("agora/v2/vouch"),
      groupId,
      fromB64u(card.key),
      fromB64u(card.box),
      utf8(card.name ?? ""),
    ),
  );
}

/** The card `box` of a pqbox KEM public key: its SHA-256, base64url. */
export function boxDigest(boxKey: Uint8Array): string {
  return toB64u(digest(boxKey));
}

/** Whether `boxKey` (base64url) is the key a card's `box` names. */
export function matchesCard(card: MemberCard, boxKey: string): boolean {
  try {
    return equalBytes(digest(fromB64u(boxKey)), fromB64u(card.box));
  } catch {
    return false;
  }
}

export const DOMAIN = {
  pop: "agora/v1/sig/pop",
  vouch: "agora/v1/sig/vouch",
  key: "agora/v1/sig/key",
} as const;

export function createTag(nonce: string): Bytes {
  return concat(utf8("agora/v1/tag/create:"), fromB64u(nonce));
}

export function voteTag(groupId: Uint8Array, pollId: string): Bytes {
  return concat(utf8("agora/v1/tag/vote:"), groupId, utf8(pollId));
}

export function pledgeTag(groupId: Uint8Array, actionId: string): Bytes {
  return concat(utf8("agora/v1/tag/pledge:"), groupId, utf8(actionId));
}

export function passTag(groupId: Uint8Array, batchId: string): Bytes {
  return concat(utf8("agora/v1/tag/pass:"), groupId, utf8(batchId));
}

/** What an entry password's ring signature covers: the newcomer it lets in. */
export function passMessage(groupId: Uint8Array, card: MemberCard): Bytes {
  return digest(concat(utf8("agora/v2/pass"), groupId, fromB64u(card.key), fromB64u(card.box)));
}

export function requestContext(groupId: Uint8Array): Bytes {
  return concat(utf8("agora/v1/request:"), groupId);
}

export function boxContext(groupId: Uint8Array, kid: string): Bytes {
  return concat(utf8("agora/v1/box:"), groupId, utf8(kid));
}

export function pastContext(groupId: Uint8Array, kids: readonly string[]): Bytes {
  return concat(utf8("agora/v2/past:"), groupId, utf8(kids.join()));
}

// ---------------------------------------------------------------------------
// Parsing: everything from the network is untrusted.

const B64U = /^[A-Za-z0-9_-]+$/;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isText = (v: unknown, max = MAX_TEXT, min = 0): v is string =>
  typeof v === "string" && v.length >= min && v.length <= max;

function isBin(v: unknown, len?: number): v is string {
  if (typeof v !== "string" || !B64U.test(v)) return false;
  try {
    const b = fromB64u(v);
    return len === undefined || b.length === len;
  } catch {
    return false;
  }
}

const isKey = (v: unknown): v is string => isBin(v, 32);

function isCard(v: unknown): v is MemberCard {
  if (!isObj(v) || !isKey(v.key) || !isKey(v.box)) return false;
  return v.name === undefined || isText(v.name, MAX_NAME, 1);
}

function isRing(v: unknown): v is string[] {
  return isKeys(v, MAX_MEMBERS) && v.length > 0;
}

const isKid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{16}$/.test(v);

function isPast(v: unknown): v is PastKeys[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_KEY_BOXES) return false;
  return v.every((p) => {
    if (!isObj(p) || !isKey(p.to) || !isBin(p.box) || !Array.isArray(p.kids)) return false;
    return p.kids.length > 0 && p.kids.length <= MAX_PAST && p.kids.every(isKid);
  });
}

/** Sorted, unique keys. */
function isKeys(v: unknown, max: number): v is string[] {
  if (!Array.isArray(v) || v.length > max) return false;
  for (let i = 0; i < v.length; i++) {
    if (!isKey(v[i])) return false;
    if (i > 0 && (v[i - 1] as string) >= (v[i] as string)) return false;
  }
  return true;
}

const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

/** Sorted, unique event ids. */
function isSeen(v: unknown): v is string[] | undefined {
  if (v === undefined) return true;
  if (!Array.isArray(v) || v.length > MAX_SEEN) return false;
  return v.every((id, i) => isId(id) && (i === 0 || (v[i - 1] as string) < id));
}

/** What a vouch says its voucher knew: nothing comes without `seen`, or it would not be signed. */
function isKnown(v: Record<string, unknown>): boolean {
  if (!isSeen(v.seen)) return false;
  if (v.auto !== undefined && (v.auto !== true || v.of !== undefined || v.seen === undefined))
    return false;
  return v.of === undefined || (v.seen !== undefined && isRing(v.of));
}

function isChoice(v: unknown, multi: boolean, options: number): v is number[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > options) return false;
  if (!multi && v.length !== 1) return false;
  for (let i = 0; i < v.length; i++) {
    if (!isInt(v[i], 0, options - 1)) return false;
    if (i > 0 && (v[i - 1] as number) >= (v[i] as number)) return false;
  }
  return true;
}

/** Shape checks only; signatures and membership are checked in ./group.ts. */
export function parseEvent(raw: unknown): AgoraEvent | null {
  if (!isObj(raw) || !isInt(raw.ts) || typeof raw.sig !== "string" || !isBin(raw.sig)) return null;
  const e = raw;
  switch (e.t) {
    case "genesis":
    case "genesis/2": {
      const p = e.policy;
      if (!isText(e.name, MAX_NAME, 1) || !isText(e.about) || !isCard(e.founder)) return null;
      if (!isBin(e.boxKey, BOX_KEY_LEN)) return null;
      if (!isObj(p) || !isInt(p.vouches, 0, MAX_MEMBERS) || !Array.isArray(p.issuers)) return null;
      if (p.issuers.length > 8 || !p.issuers.every((i) => isBin(i, 96))) return null;
      if (p.vouches === 0 && p.issuers.length === 0) return null;
      return raw as unknown as Genesis;
    }
    case "request":
      if (!isKey(e.to) || !isBin(e.box) || !isBin(e.sig, 64)) return null;
      if (fromB64u(e.box).length > MAX_REQUEST_BOX) return null;
      return raw as unknown as RequestEvent;
    case "vouch":
      if (!isCard(e.for) || !isKey(e.by) || !isBin(e.sig, 64) || !isKnown(e)) return null;
      return raw as unknown as VouchEvent;
    case "admit": {
      if (!isCard(e.member) || !Array.isArray(e.vouches) || e.vouches.length > MAX_MEMBERS)
        return null;
      if (!isBin(e.boxKey, BOX_KEY_LEN)) return null;
      if (!e.vouches.every((v) => isObj(v) && isKey(v.by) && isBin(v.sig, 64) && isKnown(v)))
        return null;
      if (!isSeen(e.seen)) return null;
      const t = e.ticket;
      if (t !== undefined && !(isObj(t) && isBin(t.issuer, 96) && isBin(t.sig, 48))) return null;
      const ps = e.pass;
      if (ps !== undefined && !(isObj(ps) && isText(ps.batch, 32, 32) && isBin(ps.sig)))
        return null;
      if (e.vouches.length === 0 && t === undefined && ps === undefined) return null;
      return raw as unknown as Admit;
    }
    case "passes": {
      if (!isBin(e.issuer, 96) || !isRing(e.keys) || !isBin(e.nonce, 16) || !isBin(e.sig, 48))
        return null;
      return raw as unknown as PassBatch;
    }
    case "poll": {
      if (!isText(e.q, MAX_TEXT, 1) || typeof e.multi !== "boolean" || !isInt(e.closes))
        return null;
      if (!Array.isArray(e.options) || e.options.length < 2 || e.options.length > MAX_OPTIONS)
        return null;
      if (!e.options.every((o) => isText(o, 200, 1))) return null;
      if (!isRing(e.ring) || !isBin(e.nonce, 16)) return null;
      if (e.exclude !== undefined && (!isKey(e.exclude) || e.options.length !== 2 || e.multi))
        return null;
      if (!isSeen(e.seen)) return null;
      return raw as unknown as Poll;
    }
    case "vote":
      if (!isText(e.poll, 32, 32) || !isInt(e.seq) || !Array.isArray(e.choice)) return null;
      if (!isChoice(e.choice, true, MAX_OPTIONS)) return null;
      return raw as unknown as Vote;
    case "action":
      if (!isText(e.title, 200, 1) || !isText(e.details) || !isInt(e.closes)) return null;
      if (!isInt(e.threshold, 1, MAX_MEMBERS) || !isRing(e.ring) || !isBin(e.nonce, 16))
        return null;
      return raw as unknown as Action;
    case "pledge":
      if (!isText(e.action, 32, 32) || !isInt(e.seq) || typeof e.on !== "boolean") return null;
      return raw as unknown as Pledge;
    case "key":
      if (!isKey(e.by) || !isKid(e.kid)) return null;
      if (!Array.isArray(e.boxes) || e.boxes.length === 0 || e.boxes.length > MAX_KEY_BOXES)
        return null;
      if (!e.boxes.every((b) => isObj(b) && isKey(b.to) && isBin(b.box))) return null;
      if (e.out !== undefined && !isKeys(e.out, MAX_OUT)) return null;
      if (e.past !== undefined && !isPast(e.past)) return null;
      return raw as unknown as KeyEvent;
    case "rules": {
      if (e.rules !== 2 || !isKey(e.by) || !isRing(e.members) || !isBin(e.sig, 64)) return null;
      if (e.replaces !== undefined && !isId(e.replaces)) return null;
      const x = e.excluded;
      if (!Array.isArray(x) || x.length > MAX_MEMBERS) return null;
      const ok = x.every(
        (m, i) =>
          isObj(m) &&
          isKey(m.key) &&
          isInt(m.at) &&
          (i === 0 || (x[i - 1] as { key: string }).key < m.key),
      );
      return ok ? (raw as unknown as RulesEvent) : null;
    }
    case "agree":
      if (!isId(e.rules) || !isKey(e.by) || !isBin(e.sig, 64)) return null;
      return raw as unknown as AgreeEvent;
    case "witness":
      if (!isId(e.of) || !isKey(e.by) || !isBin(e.sig, 64)) return null;
      return raw as unknown as WitnessEvent;
    default:
      return null;
  }
}

/** A card from untrusted JSON, or null. */
export function asCard(v: unknown): MemberCard | null {
  return isCard(v) ? { key: v.key, box: v.box, ...(v.name ? { name: v.name } : {}) } : null;
}

/** A choice is valid for a given poll (the parser only knows the global bounds). */
export function validChoice(poll: Poll, choice: number[]): boolean {
  return isChoice(choice, poll.multi, poll.options.length);
}

export function b64(b: Uint8Array): string {
  return toB64u(b);
}
