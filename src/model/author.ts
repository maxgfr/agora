/**
 * Writing events: this device's keys in one group, and the signed events it
 * makes with them. A member has, per group (never reused across groups, so
 * two groups cannot link their members), a 32-byte seed from which the
 * ristretto voting key is derived, and a pqbox KEM key pair (`pqbox-max`)
 * that group keys are boxed to.
 */
import { blindRequest, type Issuer, issuerSign } from "../crypto/blind";
import { type KeyPair, keyPairFromSeed, ringSign, schnorrSign } from "../crypto/ristretto";
import { type BoxKeyPair, boxKeyPair, boxSeal, type GroupKeys, keyId } from "../crypto/seal";
import { type Bytes, concat, fromB64u, randomBytes, toB64u, utf8 } from "../lib/bytes";
import {
  type Action,
  type Admit,
  type AgreeEvent,
  boxContext,
  boxDigest,
  createTag,
  DOMAIN,
  type Genesis,
  type KeyBox,
  type KeyEvent,
  MAX_KEY_BOXES,
  type MemberCard,
  type PassBatch,
  type PastKeys,
  type Pledge,
  type Policy,
  type Poll,
  passMessage,
  passTag,
  pastContext,
  pledgeTag,
  type RequestEvent,
  type RulesEvent,
  requestContext,
  signedMessage,
  type Vote,
  type Vouch,
  type VouchEvent,
  voteTag,
  vouchMessage,
  type WitnessEvent,
} from "./events";

export interface Me {
  seed: Bytes;
  sign: KeyPair;
  box: BoxKeyPair;
  /** The pqbox KEM public key, base64url (published in our genesis or admission). */
  boxKey: string;
  card: MemberCard;
}

/** Someone a key can be boxed to: their card's `box` and the pqbox KEM key it names. */
export interface Recipient {
  box: string;
  boxKey: string;
}

export function meFromKeys(seed: Uint8Array, box: BoxKeyPair, name?: string): Me {
  const sign = keyPairFromSeed(seed);
  const card: MemberCard = { key: toB64u(sign.pub), box: boxDigest(box.pub) };
  if (name) card.name = name;
  return {
    seed: Uint8Array.from(seed),
    sign,
    box: { secret: Uint8Array.from(box.secret), pub: Uint8Array.from(box.pub) },
    boxKey: toB64u(box.pub),
    card,
  };
}

export function newMe(name?: string): Me {
  return meFromKeys(randomBytes(32), boxKeyPair(), name);
}

export function createGenesis(
  g: GroupKeys,
  me: Me,
  opts: { name: string; about: string; policy: Policy; rules?: 1 | 2 },
  now = Date.now(),
): Genesis {
  const ev: Genesis = {
    t: opts.rules === 1 ? "genesis" : "genesis/2",
    ts: now,
    name: opts.name,
    about: opts.about,
    policy: opts.policy,
    founder: me.card,
    boxKey: me.boxKey,
    sig: "",
  };
  ev.sig = toB64u(schnorrSign(DOMAIN.pop, me.sign.secret, signedMessage(g.groupId, ev)));
  return ev;
}

/** A member's signature admitting `card` (shown to them as a QR code or a link). */
export function vouchFor(g: GroupKeys, voucher: Me, card: MemberCard, known: Known = {}): Vouch {
  const k: Known = {};
  if (known.seen) k.seen = [...known.seen].sort();
  if (known.seen && known.of) k.of = [...known.of].sort();
  if (known.seen && known.auto) k.auto = true;
  return {
    by: voucher.card.key,
    sig: toB64u(schnorrSign(DOMAIN.vouch, voucher.sign.secret, vouchMessage(g.groupId, card, k))),
    ...k,
  };
}

/** What a voucher knows, signed with the vouch under the second rules. */
export interface Known {
  seen?: string[];
  of?: string[];
  auto?: true;
}

/** The founder proposes to move an older group to the second rules, from the roster given. */
export function createRules(
  g: GroupKeys,
  me: Me,
  members: readonly string[],
  excluded: readonly { key: string; at: number }[],
  now = Date.now(),
  replaces?: string,
): RulesEvent {
  const ev: RulesEvent = {
    t: "rules",
    ts: now,
    rules: 2,
    members: [...members].sort(),
    excluded: excluded
      .map(({ key, at }) => ({ key, at }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    by: me.card.key,
    sig: "",
  };
  if (replaces) ev.replaces = replaces;
  ev.sig = toB64u(schnorrSign(DOMAIN.pop, me.sign.secret, signedMessage(g.groupId, ev)));
  return ev;
}

/** This device takes the founder's move `rules`. */
export function createAgree(g: GroupKeys, me: Me, rules: string, now = Date.now()): AgreeEvent {
  const ev: AgreeEvent = { t: "agree", ts: now, rules, by: me.card.key, sig: "" };
  ev.sig = toB64u(schnorrSign(DOMAIN.pop, me.sign.secret, signedMessage(g.groupId, ev)));
  return ev;
}

/** This device saw a result: a motion that passed, or a move everyone it lists agreed to. */
export function createWitness(g: GroupKeys, me: Me, of: string, now = Date.now()): WitnessEvent {
  const ev: WitnessEvent = { t: "witness", ts: now, of, by: me.card.key, sig: "" };
  ev.sig = toB64u(schnorrSign(DOMAIN.pop, me.sign.secret, signedMessage(g.groupId, ev)));
  return ev;
}

/** Asks the member `to` to vouch for us (only they can open it). */
export function createRequest(g: GroupKeys, me: Me, to: Recipient, now = Date.now()): RequestEvent {
  const box = boxSeal(
    fromB64u(to.boxKey),
    utf8(JSON.stringify({ card: me.card })),
    requestContext(g.groupId),
  );
  const ev: RequestEvent = { t: "request", ts: now, to: to.box, box: toB64u(box), sig: "" };
  ev.sig = toB64u(schnorrSign(DOMAIN.pop, me.sign.secret, signedMessage(g.groupId, ev)));
  return ev;
}

/** The same vouch, published to the group for the newcomer's device to collect. */
export function createVouchEvent(
  g: GroupKeys,
  voucher: Me,
  card: MemberCard,
  now = Date.now(),
  known: Known = {},
): VouchEvent {
  return { t: "vouch", ts: now, for: card, ...vouchFor(g, voucher, card, known) };
}

// ---------------------------------------------------------------------------
// Entry passwords

/** No 0/O, 1/I/L: easy to read out loud and to type. 31 symbols, 12 of them: ~59 bits. */
export const PASS_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const PASS_LEN = 12;

export function newPassword(): string {
  const out: string[] = [];
  // Rejection sampling: no bias towards the first symbols.
  while (out.length < PASS_LEN) {
    for (const b of randomBytes(16)) {
      if (b < 248 && out.length < PASS_LEN) out.push(PASS_ALPHABET[b % 31] as string);
    }
  }
  const s = out.join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** A password as typed (any case, spaces or dashes), or null if it cannot be one. */
export function normalizePassword(text: string): string | null {
  const s = text.toUpperCase().replace(/[\s-]/g, "");
  if (s.length !== PASS_LEN) return null;
  for (const c of s) if (!PASS_ALPHABET.includes(c)) return null;
  return s;
}

/** The key a password stands for, in this group. */
export function passKey(g: GroupKeys, password: string): KeyPair {
  return keyPairFromSeed(concat(utf8("agora/v1/pass-key:"), g.groupId, utf8(password)));
}

/** A batch of new passwords: the event (public keys, signed by the organizer) and the passwords. */
export function createPassBatch(
  g: GroupKeys,
  issuer: Issuer,
  count: number,
  now = Date.now(),
): { event: PassBatch; passwords: string[] } {
  const passwords = Array.from({ length: count }, newPassword);
  const ev: PassBatch = {
    t: "passes",
    ts: now,
    issuer: toB64u(issuer.pub),
    keys: passwords.map((p) => toB64u(passKey(g, normalizePassword(p) as string).pub)).sort(),
    nonce: toB64u(randomBytes(16)),
    sig: "",
  };
  ev.sig = toB64u(issuerSign(issuer.secret, signedMessage(g.groupId, ev)));
  return { event: ev, passwords };
}

/** The proof that we hold one of `batch`'s passwords, for our card. */
export function passProof(
  g: GroupKeys,
  me: Me,
  batch: PassBatch,
  batchId: string,
  password: string,
): { batch: string; sig: string } {
  const key = passKey(g, password);
  const index = batch.keys.indexOf(toB64u(key.pub));
  if (index < 0) throw new Error("password not in this batch");
  const sig = ringSign(
    passMessage(g.groupId, me.card),
    batch.keys.map((k) => fromB64u(k)),
    index,
    key.secret,
    passTag(g.groupId, batchId),
  );
  return { batch: batchId, sig: toB64u(sig) };
}

export function createAdmit(
  g: GroupKeys,
  me: Me,
  proof: {
    vouches: Vouch[];
    ticket?: { issuer: string; sig: string };
    pass?: { batch: string; sig: string };
    seen?: string[];
  },
  now = Date.now(),
): Admit {
  const ev: Admit = {
    t: "admit",
    ts: now,
    member: me.card,
    boxKey: me.boxKey,
    vouches: proof.vouches,
    sig: "",
  };
  if (proof.ticket) ev.ticket = proof.ticket;
  if (proof.pass) ev.pass = proof.pass;
  if (proof.seen) ev.seen = [...proof.seen].sort();
  ev.sig = toB64u(schnorrSign(DOMAIN.pop, me.sign.secret, signedMessage(g.groupId, ev)));
  return ev;
}

/** A blinded ticket request for this member key (the organizer signs it without seeing it). */
export function ticketRequest(g: GroupKeys, me: Me) {
  return blindRequest(g.groupId, me.sign.pub);
}

function ringIndex(ring: readonly string[], me: Me): number {
  const i = ring.indexOf(me.card.key);
  if (i < 0) throw new Error("you are not in this ring");
  return i;
}

const ringBytes = (ring: readonly string[]) => ring.map((k) => fromB64u(k));

export function createPoll(
  g: GroupKeys,
  me: Me,
  ring: string[],
  opts: {
    q: string;
    options: string[];
    multi: boolean;
    closes: number;
    exclude?: string;
    seen?: string[];
  },
  now = Date.now(),
): Poll {
  const ev: Poll = {
    t: "poll",
    ts: now,
    q: opts.q,
    options: opts.options,
    multi: opts.multi,
    closes: opts.closes,
    ring: [...ring].sort(),
    nonce: toB64u(randomBytes(16)),
    sig: "",
  };
  if (opts.exclude) ev.exclude = opts.exclude;
  if (opts.exclude && opts.seen) ev.seen = [...opts.seen].sort();
  ev.sig = toB64u(
    ringSign(
      signedMessage(g.groupId, ev),
      ringBytes(ev.ring),
      ringIndex(ev.ring, me),
      me.sign.secret,
      createTag(ev.nonce),
    ),
  );
  return ev;
}

export function createVote(
  g: GroupKeys,
  me: Me,
  poll: Poll,
  pollId: string,
  choice: number[],
  seq: number,
  now = Date.now(),
): Vote {
  const ev: Vote = {
    t: "vote",
    ts: now,
    poll: pollId,
    choice: [...choice].sort((a, b) => a - b),
    seq,
    sig: "",
  };
  ev.sig = toB64u(
    ringSign(
      signedMessage(g.groupId, ev),
      ringBytes(poll.ring),
      ringIndex(poll.ring, me),
      me.sign.secret,
      voteTag(g.groupId, pollId),
    ),
  );
  return ev;
}

export function createAction(
  g: GroupKeys,
  me: Me,
  ring: string[],
  opts: { title: string; details: string; threshold: number; closes: number },
  now = Date.now(),
): Action {
  const ev: Action = {
    t: "action",
    ts: now,
    title: opts.title,
    details: opts.details,
    threshold: opts.threshold,
    closes: opts.closes,
    ring: [...ring].sort(),
    nonce: toB64u(randomBytes(16)),
    sig: "",
  };
  ev.sig = toB64u(
    ringSign(
      signedMessage(g.groupId, ev),
      ringBytes(ev.ring),
      ringIndex(ev.ring, me),
      me.sign.secret,
      createTag(ev.nonce),
    ),
  );
  return ev;
}

export function createPledge(
  g: GroupKeys,
  me: Me,
  action: Action,
  actionId: string,
  on: boolean,
  seq: number,
  now = Date.now(),
): Pledge {
  const ev: Pledge = { t: "pledge", ts: now, action: actionId, on, seq, sig: "" };
  ev.sig = toB64u(
    ringSign(
      signedMessage(g.groupId, ev),
      ringBytes(action.ring),
      ringIndex(action.ring, me),
      me.sign.secret,
      pledgeTag(g.groupId, actionId),
    ),
  );
  return ev;
}

/**
 * Size in JSON of a recipient's box, of an earlier key given with it and of an excluded member's
 * key, and of the rest at most.
 */
const BOX_JSON = 2435;
const PAST_JSON = 62;
const OUT_JSON = 46;
const KEY_EVENT_JSON = 400;
/** What fits in a 32 KiB padded event: common relays refuse the next size up (64 KiB of base64). */
const EVENT_ROOM = 32 * 1024 - 4;

/**
 * Boxes `key` to each recipient's pqbox KEM key (a rekey, or a grant to newcomers), in as many
 * key events as it takes ({@link MAX_KEY_BOXES} recipients each, fewer when many are excluded).
 * `out` is whom the key is not for: everyone known to be excluded (second rules only). `past` holds
 * the earlier keys to give along, by card `box`.
 */
export function createKeyEvents(
  g: GroupKeys,
  me: Me,
  key: Uint8Array,
  recipients: readonly Recipient[],
  now = Date.now(),
  out?: readonly string[],
  past?: ReadonlyMap<string, readonly Uint8Array[]>,
): KeyEvent[] {
  const kid = keyId(key);
  const most = EVENT_ROOM - KEY_EVENT_JSON - (out?.length ?? 0) * OUT_JSON;
  const events: KeyEvent[] = [];
  let boxes: KeyBox[] = [];
  let given: PastKeys[] = [];
  let room = most;
  const flush = () => {
    if (boxes.length === 0) return;
    const ev: KeyEvent = {
      t: "key",
      ts: now,
      by: me.card.key,
      kid,
      boxes,
      ...(out ? { out: [...out].sort() } : {}),
      ...(given.length ? { past: given } : {}),
      sig: "",
    };
    ev.sig = toB64u(schnorrSign(DOMAIN.key, me.sign.secret, signedMessage(g.groupId, ev)));
    events.push(ev);
    boxes = [];
    given = [];
    room = most;
  };
  for (const r of recipients) {
    const old = past?.get(r.box) ?? [];
    const size = BOX_JSON + (old.length ? BOX_JSON + old.length * PAST_JSON : 0);
    if (boxes.length === MAX_KEY_BOXES || size > room) flush();
    room -= size;
    const to = fromB64u(r.boxKey);
    boxes.push({ to: r.box, box: toB64u(boxSeal(to, key, boxContext(g.groupId, kid))) });
    if (old.length === 0) continue;
    const kids = old.map(keyId);
    const box = toB64u(boxSeal(to, concat(...old), pastContext(g.groupId, kids)));
    given.push({ to: r.box, kids, box });
  }
  flush();
  return events;
}
