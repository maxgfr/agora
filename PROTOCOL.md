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

The invitation is `https://…/agora/#g=<b64url(S)>.<b64url(genesisId)>`. The genesis id pins the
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

- `genesis {name, about, policy: {vouches, issuers[]}, founder: card, boxKey, sig: pop}`
- `request {to, box, sig: pop}` — a newcomer asks the member whose card `box` is `to` to vouch:
  `box = boxSeal(member's boxKey, JSON {card}, "agora/v1/request:" ‖ groupId)`; `sig` is the newcomer's pop
  signature, checked by the recipient against the key inside the box (nobody else can check it,
  nor see who asks)
- `passes {issuer, keys[], nonce, sig: BLS}` — a batch of one-time entry passwords: each password
  `p` (12 symbols of `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, ~59 bits) stands for the key
  `keyPairFromSeed("agora/v1/pass-key:" ‖ groupId ‖ p)`; only the public keys are listed, signed
  by the organizer (BLS, DST `AGORA-V1-ISSUER_…`)
- `vouch {for: card, by, sig: vouch}` — a vouch published for the newcomer's device to collect
- `admit {member: card, boxKey, vouches: [{by, sig}], ticket?: {issuer, sig}, pass?: {batch, sig}, sig: pop}`
  — `pass.sig` is an LSAG over the batch's keys, tag `"agora/v1/tag/pass:" ‖ groupId ‖ batch`,
  message `SHA-256("agora/v2/pass" ‖ groupId ‖ key ‖ box)`: its key image spends the password
- `poll {q, options[2..20], multi, closes, ring[], nonce, exclude?, sig: LSAG(create)}`
- `vote {poll, choice[], seq, sig: LSAG(vote)}`
- `action {title, details, threshold, closes, ring[], nonce, sig: LSAG(create)}`
- `pledge {action, on, seq, sig: LSAG(pledge)}`
- `key {by, kid, boxes: [{to, box}] (1 to 12), sig: schnorr}`

A card is `{key, box, name?}`: the ristretto key, the SHA-256 of the member's pqbox KEM public
key, a pseudonym. The KEM public key itself (`boxKey`, a 1,671-byte `pqbox-max` key) is too large
for a QR code, so it is published once, in the member's `genesis` or `admit`, which is valid only
if `SHA-256(boxKey) = card.box` and pqbox parses `boxKey` as a `pqbox-max` KEM public key. A vouch
signs `SHA-256("agora/v2/vouch" ‖ groupId ‖ key ‖ box ‖ name)`, so it commits to the KEM key
through its digest.

## Boxes

```
boxSeal(boxKey, data, ctx) = pqbox.seal(boxKey, SHA-256("agora/v2/box-context" ‖ ctx) ‖ data)
```

A pqbox sealed box is anonymous and carries no associated data, so the context is bound by
sealing its digest in front of the data; `boxOpen` refuses a box whose digest differs. Boxes are
1,711 bytes plus their content (ML-KEM-1024 ciphertext 1,568 bytes, P-384 point 97 bytes).

## Folding

Every device folds the events whose signatures check, deterministically
(`src/model/group.ts`):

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
