# agora protocol, version 2

This describes what a device sends, stores and checks. The reference implementation is in
`src/crypto` and `src/model`.

Version 2 moves agora's encryption, key exchange and hashing to
[pqbox](https://github.com/maxgfr/pqbox) (npm `pqbox`, suite `pqbox-max`). Version 1 (X25519
boxes) is not read anymore.

## Primitives

| Use                                   | Primitive                                                                                                  | From                             |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Boxes (group keys, vouch requests)    | pqbox sealed box, suite `pqbox-max`: ML-KEM-1024 + ECDH P-384 hybrid KEM, HKDF-SHA-256, XChaCha20-Poly1305 | pqbox                            |
| Event encryption, device lock         | pqbox AEAD: XChaCha20-Poly1305, random 192-bit nonce                                                       | pqbox                            |
| Key derivation                        | HKDF-SHA-256                                                                                               | pqbox                            |
| Ids, signed messages, fingerprints    | SHA-256                                                                                                    | pqbox                            |
| Member keys, vouches, ring signatures | ristretto255 (RFC 9496), SHA-512                                                                           | `@noble/curves`, `@noble/hashes` |
| Hash to group                         | `hash_to_ristretto255` (RFC 9380), per-purpose DST                                                         | `@noble/curves`                  |
| Blind tickets                         | BLS on BLS12-381, signatures in G1 (48 bytes), keys in G2 (96 bytes)                                       | `@noble/curves`                  |
| Device lock key                       | Argon2id, `passwordDeriveKey` (lock version 0x02: m = 64 MiB, t = 3, p = 1; 16-byte salt)                  | pqbox                            |
| Relay events                          | Nostr NIP-01 (secp256k1 Schnorr, one throwaway key per event)                                              | `@noble/curves`                  |

pqbox has no ring signatures and no blind signatures, so those stay on `@noble`. Nostr imposes
secp256k1.

pqbox objects (keys, sealed boxes, AEAD ciphertexts) carry pqbox's own 6-byte `PQB` header; agora
reads `pqbox-max` objects only (pqbox's default suite policy).

All signed and hashed inputs are length-prefixed (`u32` big endian) and domain-separated.

## Group keys

A group is a 32-byte secret `S`. With `HKDF(S, info)` (HKDF-SHA-256, no salt):

- `groupId = HKDF(S, "agora/v2/group-id", 16)`, named in every signature;
- `topic = HKDF(S, "agora/v2/topic")`, the hex `#t` tag of the group's relay events;
- `signalTopic = HKDF(S, "agora/v2/signal-topic")`, where devices meet for WebRTC;
- `linkKey = HKDF(S, "agora/v2/link-key")`, the first event key.

A key's id is `SHA-256("agora/v2/key-id" ‖ key)[0..8]`.

The invitation is `https://agora.maxgfr.fr/#g=<b64url(S)>.<b64url(genesisId)>`. The genesis id pins the
founding event: an event claiming to be another genesis is ignored.

## Sealed events

```
sealed = 0x02 ‖ keyId (8) ‖ pqbox.encrypt(key, pad(json), aad)
aad    = 0x02 ‖ keyId ‖ groupId
pad(x) = u32(len x) ‖ x ‖ zeros, to the next power of two (at least 256 bytes)
```

`pqbox.encrypt` is XChaCha20-Poly1305 with a random 24-byte nonce; its output is pqbox's AEAD
object (`PQB` header ‖ nonce ‖ ciphertext ‖ tag).

Plaintext is at most 96 KiB. On the wire a sealed event is base64url. Its **wire id** is
`SHA-256(wire)[0..16]` (used to de-duplicate and in peer sync). Its **event id** is
`SHA-256(canonical(event))[0..16]`, hex, where `canonical` is JSON with sorted keys; ids name
polls and actions independently of how they were sealed.

`genesis`, `request`, `passes`, `vouch`, `admit` and `key` events are sealed with the link key, so that a newcomer
holding only the invitation can follow admissions. Content events (`poll`, `vote`, `action`,
`pledge`) are sealed with the newest key the author holds.

## Signatures

`signedMessage(ev) = SHA-256("agora/v2/event" ‖ groupId ‖ canonical(ev without sig))`.

**Schnorr** (domain `d`, secret `x`, public `P = xG`): `k` hedged (hash of `x`, the message and
32 random bytes), `R = kG`, `c = H_s(d, R, P, m)`, `s = k + c·x`; signature `R ‖ s` (64 bytes);
check `sG = R + cP`. Domains: `agora/v1/sig/pop` (an event signed by its author),
`agora/v1/sig/vouch`, `agora/v1/sig/key`.

**LSAG with an event tag.** Ring `P_0…P_{n-1}` (sorted, unique), tag `T`,
`H = hash_to_ristretto255(T, DST = "agora/v1/lsag-tag")`, key image `I = x·H`.
Signing at index `π`: random `α`, `c_{π+1} = H_s(D, H, I, m, αG, αH)`; for every other `i`,
random `s_i`, `c_{i+1} = H_s(D, H, I, m, s_iG + c_iP_i, s_iH + c_iI)`; `s_π = α − c_π·x`.
`D = SHA-512(u32(n) ‖ P_0 ‖ … ‖ P_{n-1})`, domain `agora/v1/lsag`.
Signature: `I ‖ c_0 ‖ s_0 ‖ … ‖ s_{n-1}` (`32·(n+2)` bytes). Verification recomputes the chain
from `c_0` and checks it closes. Tags:

| Event                       | Tag                                                              |
| --------------------------- | ---------------------------------------------------------------- |
| `poll`, `action` (creation) | `"agora/v1/tag/create:" ‖ nonce` (fresh: creating is unlinkable) |
| `vote`                      | `"agora/v1/tag/vote:" ‖ groupId ‖ pollId`                        |
| `pledge`                    | `"agora/v1/tag/pledge:" ‖ groupId ‖ actionId`                    |

**Blind tickets.** `M = hash_to_G1(groupId ‖ memberKey, DST = "AGORA-V1-TICKET_BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_")`.
The requester picks `r`, sends `r·M`; the organizer returns `sk·r·M`; the requester computes
`σ = r⁻¹·(sk·r·M)` and checks `e(σ, G2) = e(M, pk)`.

## Events

All carry `t` (type), `ts` (milliseconds) and `sig`. Binary fields are base64url.

- `genesis {name, about, policy: {vouches, issuers[]}, founder: card, boxKey, sig: pop}`. `t` is
  `"genesis"` (first membership rules) or `"genesis/2"` (second rules, every new group). A client
  that only knows the first rules cannot parse the second, and keeps "looking for the group"
  instead of computing another roster.
- `request {to, box, sig: pop}` — a newcomer asks the member whose card `box` is `to` to vouch:
  `box = boxSeal(member's boxKey, JSON {card}, "agora/v1/request:" ‖ groupId)`; `sig` is the newcomer's pop
  signature, checked by the recipient against the key inside the box (nobody else can check it,
  nor see who asks)
- `passes {issuer, keys[], nonce, sig: BLS}` — a batch of one-time entry passwords: each password
  `p` (12 symbols of `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, ~59 bits) stands for the key
  `keyPairFromSeed("agora/v1/pass-key:" ‖ groupId ‖ p)`; only the public keys are listed, signed
  by the organizer (BLS, DST `AGORA-V1-ISSUER_…`)
- `vouch {for: card, by, seen?, of?, auto?, sig: vouch}` — a vouch published for the newcomer's device to collect
- `rules {rules: 2, members[], excluded: [{key, at}], replaces?, by, sig: pop}` — the founder proposes
  to move a group made under the first rules to the second; `replaces` is the proposal it stands for
  (see "Moving an older group")
- `agree {rules, by, sig: pop}` — a member's device takes the proposal `rules` (an event id)
- `witness {of, by, sig: pop}` — a member's device saw the result `of` (an event id): a motion to exclude
  that passed, or a proposal to move everyone agreed to. Sealed with the link key, like `rules` and `agree`
- `admit {member: card, boxKey, vouches: [{by, sig, seen?, of?, auto?}], ticket?: {issuer, sig}, pass?: {batch, sig}, seen?, sig: pop}`
  — `pass.sig` is an LSAG over the batch's keys, tag `"agora/v1/tag/pass:" ‖ groupId ‖ batch`,
  message `SHA-256("agora/v2/pass" ‖ groupId ‖ key ‖ box)`: its key image spends the password
- `poll {q, options[2..20], multi, closes, ring[], nonce, exclude?, seen?, sig: LSAG(create)}`
- `vote {poll, choice[], seq, sig: LSAG(vote)}`
- `action {title, details, threshold, closes, ring[], nonce, sig: LSAG(create)}`
- `pledge {action, on, seq, sig: LSAG(pledge)}`
- `key {by, kid, boxes: [{to, box}] (1 to 12), out?, past?: [{to, kids[], box}], sig: schnorr}` — `out`:
  sorted keys of everyone its author knew to be excluded; the second rules need it. `past`: the keys
  `kids` (at most 64), one after the other, boxed under `"agora/v2/past:" ‖ groupId ‖ kids`

A card is `{key, box, name?}`: the ristretto key, the SHA-256 of the member's pqbox KEM public
key, a pseudonym. The KEM public key itself (`boxKey`, a 1,671-byte `pqbox-max` key) is too large
for a QR code, so it is published once, in the member's `genesis` or `admit`, which is valid only
if `SHA-256(boxKey) = card.box` and pqbox parses `boxKey` as a `pqbox-max` KEM public key. A vouch
signs `SHA-256("agora/v2/vouch" ‖ groupId ‖ key ‖ box ‖ name)`, so it commits to the KEM key
through its digest. Under the second rules it signs what the voucher knew as well:
`SHA-256("agora/v3/vouch" ‖ groupId ‖ key ‖ box ‖ name ‖ canonical({auto?, of?, seen}))`.

`seen` is the sorted list of the motions to exclude that the author knew of, open or passed (at most
256). `of` is the sorted list of every member's key, given only while the group has fewer members
than an admission needs vouches. `auto` (`true`) says the voucher's device gave the vouch, not the voucher.

## Boxes

```
boxSeal(boxKey, data, ctx) = pqbox.seal(boxKey, SHA-256("agora/v2/box-context" ‖ ctx) ‖ data)
```

A pqbox sealed box is anonymous and carries no associated data, so the context is bound by
sealing its digest in front of the data; `boxOpen` refuses a box whose digest differs. Boxes are
1,711 bytes plus their content (ML-KEM-1024 ciphertext 1,568 bytes, P-384 point 97 bytes).

## Folding

Every device folds the events whose signatures check, deterministically. There are two sets of
membership rules. The genesis says which one a group follows: the invitation pins its id, so
nobody can claim the other.

### First rules (`genesis`)

Kept as they were, so that older groups read the same (`src/model/group.ts`):

1. The genesis named by the invitation sets the policy; its founder is the first member.
2. Admissions, polls, actions and key events are replayed in time order (polls, actions and keys
   at `ts + 5 min`, to tolerate clock skew). An `admit` counts if its key is new and not excluded,
   and either it carries vouches from at least `min(k, members)` distinct current members, a
   ticket from one of the policy's organizers, or a password proof over a batch from one of them
   whose key image was not spent before (batches count from `ts − 5 min`).
3. A `poll` or `action` counts if every key of its ring was a member at `ts`.
4. Votes: for each poll, the valid votes with `ts ≤ closes`; per key image, the highest `seq`
   (then the lowest id). Pledges the same way, for actions; an action is reached when the pledges
   that are `on` reach its threshold.
5. A poll with `exclude` takes effect at `closes` if option 0 has more than half of its ring.
   The excluded key leaves the roster and can never be admitted again.
6. Keys: a `key` event by a current member boxes a key to members' pqbox KEM keys
   (`box = boxSeal(boxKey, key, "agora/v1/box:" ‖ groupId ‖ kid)`, `to` = the member's card
   `box`). At most 12 boxes go in one event (about 29 KiB of JSON, a 32 KiB padding bucket):
   a rekey for a larger group is several `key` events with the same `kid`, read together.
   After an exclusion, the first online member publishes a new key boxed to the remaining
   members; members admitted later get the current key in further `key` events.

### Second rules (`genesis/2`, or after a `rules` event)

`src/model/roster.ts`. The set of events decides, never the order they came in; and no rule
trusts the date of an admission or of a motion. `q = max(2, k)` is the number of vouches an
admission needs.

1. **Roots**: the founder, or the `members` of the `rules` event the group moved with.
2. **Admission.** An `admit` counts if its key is new, was never excluded, and it carries
   - `q` vouches of members, at least `k` of them without `auto`; or
   - fewer than `q`, all with the same `of`, whose authors are exactly `of`, and `of` holds every
     root (once the admission says it has seen an exclusion pass: every member of that motion's
     ring still in); or
   - a ticket, or an unspent entry password. A password claimed by two keys belongs to the one in
     the ring of a motion that passed, else to the one with `vouch` events from more members
     (devices give them by themselves, see below), and only on a tie to the earliest.

   Vouches without `seen` count only in a group moved by a `rules` event.
3. **A vouch by an excluded member** counts only for keys in the ring of the motion that excluded
   them, and for those already excluded by a motion that one has _seen_: whoever these let in before
   stays.
4. **A motion** (`poll` with `exclude`) is judged against the group as its author knew it: the
   motions in its `seen` that passed, and whose target its ring leaves out, are applied first. In a
   motion made under these rules (it has `seen`, or the genesis is `genesis/2`) a "yes" stays: a later "no" of the same key image does not replace it. It passes at `closes` if
   - its target and its whole ring are members then, and
   - option 0 has more than half of the members **it concerns**: its target, its ring, and every
     other member, except those whose admission (the newcomer or a voucher) has _seen_ the motion,
     and those only the target ties to the group.

   A member is tied to the group if they are a root, or came with a ticket or password, or if
   `max(1, need - 1)` members already tied, other than the target, vouched for them (in the admission
   or in a `vouch` event that has not seen the motion), or if someone tied names them as a voucher,
   starting from the ring. For someone let in by one member alone, that member's vouch is not enough.
   - **A result stays.** Someone who came in since without having heard of the motion counts as if they had
     always been there. That does not undo it if more than half of the members it concerns, them included and
     the target left out, have a `witness` event for it, and option 0 has more than half of its ring.
   - Motions against a root are judged first, then by id. If members of a ring no longer stand
     once the motions already passed are applied, as many "yes" are set aside.
5. **Late members.** A member outside the ring of a motion that passed, whose admission has not
   seen it, stays a member if the rest of the rules say so, but gets no group key by itself: a
   member who is not late has to give it to them (a `key` event whose `out` names whom the motion
   excluded). Until then their own `key` events are ignored, and their device does not write. Being in
   the ring of a later motion that passed settles it too.
6. Votes, pledges, polls and actions count as under the first rules, and a poll stays readable if
   the admission of someone in its ring stops counting later. A motion shows as long as rule 4 can make it
   pass, even if someone in its ring turns out to have been excluded before it was made.
7. **Keys.** No date counts. A key is **safe** if a current member who is not late has a `key` event for
   it whose `out` holds everyone excluded, and no current member boxed it to one of them. Members
   write with a safe key and no other; of several, the one whose first `key` event is dated last.
   - No safe key while someone is excluded: a member makes one.
   - A member who boxed a key to someone all the others' `key` events for it leave out runs an app that
     does not know these rules, or passed it on: the key is no longer safe, another is made, and it does
     not go to that member until another member gives it (as in 5).

**What a device does.** A member's device adds `seen` to what it signs. It gives `of` to one
newcomer at a time: the next one waits until they are in, or ten minutes, and the device then vouches for
them again by itself. A newcomer's admission also names, in `seen`, the motions members witnessed that the
newcomer cannot read yet. When a motion passes, the device of each member in its ring says so (`witness`),
whatever that member voted. Where `k = 1`, a second member's device vouches by itself for a newcomer a
member vouched for (`auto`): the first vouch lets the person in, the second witnesses it. It does the same for
members let in by someone who was alone, and two devices do so for whoever used an entry password.

A member's device also gives earlier keys (`past`) to members nobody gave them to, under the first
rules too, and even if there is no key to write with at the time: a motion is sealed with the key of its time, so someone who came in after two exclusions
in a row would otherwise take the second person excluded for a member. Before that, a newcomer whose
vouches name a motion they cannot read keeps collecting vouches, even once they think they are in,
and asks again with those they get: someone excluded may have been the first to vouch.

Under the first rules the current key is the one dated last after the last exclusion, which any version
agrees on. If it was boxed to someone excluded all the same (by a device that had not heard of it yet, or
an app that cannot see it), an updated device makes another, at most twice after an exclusion.

It never writes with a key that is not safe: if it knows of an exclusion and there is no safe key, it
makes one first; if there is one it was not given, it waits for a member to give it. It never boxes a key to someone in that key's `out`, even if it does not know why.

### Moving an older group

Only the group's founder can propose, and everyone's device decides:

1. The founder publishes a `rules` event: the members and the exclusions as the first rules give them
   on her device.
2. The device of each member in it publishes `agree` by itself, if it holds the very same members and
   exclusions (so the founder among the members). It never agrees to two proposals unless the second
   `replaces` the first. An app that does not know the second rules cannot agree.
3. Once every member in the list agreed (its author did by signing it), the founder's device publishes a
   `witness` of it, unless she proposed another since; then the other members' devices do. Each does so only
   if it still holds the very same members and exclusions. The move takes effect once more than half of the
   list did. An agreement that arrives after the founder replaced the proposal changes nothing, and
   neither does a founder who keeps her `witness` for the day she is excluded. A device that already
   followed the move, with a version of the app that did not ask for a `witness`, publishes its own at once. From then
   on nothing under the first rules changes the roster: an older motion that had not taken effect is
   judged by rule 4, an older admission by rule 2. Polls, votes, actions and keys are read as before.
4. If the members change before that, the founder's device proposes again, with `replaces`. Vouches of the
   first rules still count for someone let in at that very moment; a second member's device gives the other.

Until the move takes effect every device keeps to the first rules, updated or not.

**Which move a device follows** (`src/model/move.ts`; dates play no part):

- the last one it agreed to that took effect; else
- the one its invitation names; else, for someone who was not a member when they first heard of it,
- the only one that took effect, if the founder is a member under the first rules and more than half of the
  members under them agreed to it (events that carry `seen` left aside: they were written after a move).
  A proposal gives way to one that `replaces` it if more than half of its members took that one too.

Otherwise the device keeps to the first rules, lets nobody in, says it cannot tell, and asks for a fresh
invitation. In a moved group an invitation ends with the move:
`#g=<b64url(S)>.<b64url(genesisId)>.<b64url(rules event id)>`; with `.0` it says the founder's move was
refused.

## Sizes

Measured with the relay event around the sealed one (JSON, base64url; padding makes it jump by powers of
two). The default relays run strfry, which refuses events over 64 KiB unless set otherwise, and announce
messages of 128 KiB (`nos.lol`, `nostr.mom`) or 1 MB (`relay.damus.io`, `relay.primal.net`) at most.

| Event                                              | 8 members | 64 members | 150 members | 256 members (most) |
| -------------------------------------------------- | --------- | ---------- | ----------- | ------------------ |
| vote                                               | 1.8 KiB   | 5.8 KiB    | 11 KiB      | 22 KiB             |
| motion to exclude                                  | 3.2 KiB   | 11 KiB     | 22 KiB      | 43 KiB             |
| motion whose author knew of 256 motions            | 22 KiB    | 22 KiB     | 43 KiB      | 43 KiB             |
| poll with the longest question and options         | 22 KiB    | 43 KiB     | 43 KiB      | **86 KiB**         |
| move (`rules`), with as many people excluded as in | 3.2 KiB   | 11 KiB     | 43 KiB      | 43 KiB             |

An admission takes 5.8 KiB with two vouches, 43 KiB if both name 256 motions, and **86 KiB** with three
such vouches; an `agree` or a `witness` 0.8 KiB; a `key` event at most 43 KiB. The two in bold are the only ones a relay
with strfry's defaults may refuse: a poll with very long texts in a group of over about 200, and an
admission in a group that wants three vouches or more and has voted on hundreds of exclusions. The app
says when no relay took a poll; peers still pass on an admission.

A `key` event takes fewer than 12 boxes when many people are excluded, so that it stays within 32 KiB
before encoding. Relays also answer a subscription with 500 stored events at most: a device that opens a
longer history gets the rest from its peers only.

## Device lock

The profile on the device can be locked with a passphrase:

```
lock = 0x02 ‖ salt (16) ‖ pqbox.encrypt(key, profile, aad = "agora/v2/vault" ‖ 0x02 ‖ salt)
key  = pqbox.passwordDeriveKey(NFKC(passphrase), salt, {mCost: 65536, tCost: 3, pCost: 1, length: 32})
```

The Argon2id costs are constants of the version byte (0x02: pqbox's defaults, 64 MiB, 3 passes,
1 lane), never read from the stored data, so a tampered lock cannot choose them. Raising them
means a new version byte. A lock with an unknown version is refused.

## Codes passed by hand

QR codes or text, each prefixed and base64url (`gid` is the 16-byte group id, so a scanner
knows which group a code is for; version 1 ticket codes have no `gid` and are still read; cards
before `AC3.` named an X25519 key and are refused):

| Code                  | Content                                                              |
| --------------------- | -------------------------------------------------------------------- |
| `AC3.` card           | `gid ‖ key ‖ box ‖ utf8(name)` (`box`: SHA-256 of the pqbox KEM key) |
| `AT2.` ticket request | `gid ‖ r·M` (48 bytes)                                               |
| `AS2.` ticket answer  | `gid ‖ sk·r·M` (48 bytes)                                            |
| `AO2.` organizer key  | `gid ‖ BLS secret` (32 bytes)                                        |

## Transport

- **Relays**: each sealed event is a Nostr event of kind 4918 with tag `["t", hex(topic)]`, signed
  by a fresh secp256k1 key. Devices subscribe to `{kinds: [4918], "#t": [topic], since}`.
- **Peers**: devices broadcast sealed `hello` messages (kind 21918, ephemeral) on the signal
  topic, over Nostr and WebTorrent trackers; the lower random tag sends a WebRTC offer, the other
  answers, each sealed with the link key. Over the data channel: `{have: [wireId]}`,
  `{want: [wireId]}`, `{wires: [sealed]}`, and new events are pushed as they come.
- **Anonymous events** (`poll`, `vote`, `action`, `pledge`) of this device go to relays only. Once a
  relay took one (`OK`), or once it comes back from someone else, and 20 to 120 seconds later, peers hear
  of it; until a relay does, it is
  sent again whenever one comes online. With relays turned off, peers are the only way out and get
  it at once.
