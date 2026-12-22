# Security model

## What agora protects

| Property                                                   | How                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Content is private to the group                            | Every event is sealed (pqbox AEAD, XChaCha20-Poly1305) with a key that comes from the invitation's `#fragment` or from a later rekey. Relays and trackers see an opaque tag and ciphertext.                                                                                                                                                                  |
| Recorded traffic stays closed to a future quantum computer | Group keys (after a rekey) and vouch requests are boxed to each member with a [pqbox](https://github.com/maxgfr/pqbox) sealed box, suite `pqbox-max`: ML-KEM-1024 + ECDH P-384 hybrid KEM. A box opens only if both ML-KEM-1024 and P-384 are broken, so recording the relays today ("harvest now, decrypt later") does not give the group keys away later.  |
| One member, one vote                                       | Votes are LSAG ring signatures with a per-poll key image: two votes by one member are recognized, and the later one replaces the earlier.                                                                                                                                                                                                                    |
| Nobody knows who voted what                                | The ring signature does not reveal which member of the ring signed (anonymity under DDH in ristretto255). Key images of the same member in two polls are unrelated, so votes cannot be linked across polls. Poll creators are anonymous too.                                                                                                                 |
| Members are real people                                    | Admission requires `k` vouches from current members, or a blind ticket from an organizer of the group.                                                                                                                                                                                                                                                       |
| Asking a member                                            | A newcomer types the member's pseudonym, and the form never says whether it exists (a request always reads as sent): the app never shows the member list to non-members (though anyone holding the link could read the admissions and their names). The request is boxed to that member, so other holders of the link see neither who asks nor whom.         |
| The organizer cannot link a ticket to a vote               | An entry password is proven with a ring signature over its whole batch: the organizer, who knows whom they gave which password, cannot tell which one was used. A scanned ticket is a blind BLS signature: the organizer never sees the member key it certifies. Either way the admission is published after a random delay.                                 |
| Excluded members lose access                               | An exclusion removes the key from future rings and is followed by a new group key boxed to the remaining members only. It holds against a member who then plays by the rules, see "Membership is not tamper-proof" below.                                                                                                                                    |
| Keys at rest                                               | Optional passphrase lock of the profile on the device: pqbox derives a key from the passphrase with Argon2id at pqbox's default costs (64 MiB, 3 passes, 1 lane, run in a worker), then encrypts with pqbox AEAD (XChaCha20-Poly1305). The costs are fixed by the lock's format version (raising them means a new version), never read from the stored data. |
| The page itself                                            | Strict CSP (`script-src 'self'`, no inline script or style), Trusted Types, frame busting, a service worker that checks the SHA-256 of every cached file.                                                                                                                                                                                                    |

## What it does not protect

- **Membership is not tamper-proof against a member who modifies the app.** The author of an
  exclusion motion chooses the ring that votes on it, and only a majority of that ring is asked
  for: a motion whose ring holds one member passes with that member's vote. Admission dates are
  claimed by their authors: an excluded member can date a vouch before the exclusion to come back
  under a new key, and receives the group key again. Until the protocol changes, trust the
  members you admit, and start a new group to be sure of leaving someone out.
- **Members you are connected to may learn your votes.** A vote goes out first over the direct
  connections you have open, and those same connections carry events you sign as yourself. The
  ring signature hides you from everyone else, not from a modified client at the other end.
- **Organizers are trusted in ticket mode.** An organizer can sign tickets for keys they control
  and create fake members. The members list shows how many came in with a ticket, and the
  organizer's desk counts tickets signed, so a group can compare with the people it knows.
  In vouching mode, colluding members can vouch for fake members in the same way.
- **An entry password is a bearer secret.** Whoever types it first gets in, and the person it
  was meant for is then refused: hand it over privately. It is only usable in its own group.
- **The link is read access.** Anyone holding the invitation can read the group's admissions and,
  until the first exclusion, its content. Send it over a channel you trust.
- **No coercion resistance.** A member can prove how they voted by revealing their secret key
  (which lets anyone recompute their key image). A coercer standing next to someone can watch
  them vote.
- **Votes in polls that were already open** when someone was excluded still count: they cannot
  be told apart from the others, by design.
- **Metadata.** Relays and trackers see IP addresses, the topic tag, the size bucket and the
  timing of events (the number of events per group, and when). WebRTC peers see each other's IP
  unless "never reveal my IP" (TURN) is on. Using Tor or a VPN hides your address from them.
- **Timestamps are claimed by their authors.** A voter could backdate a vote to slip it in after
  a poll closes; members would see it appear late.
- **Results depend on what a device received.** Two devices with the same events agree; a relay
  can withhold events (peer-to-peer sync and several relays make this harder).
- **Group size.** Rings are capped at 256 members; a vote is then about 8 KiB.
- **Browser history** holds the screens visited (`#/g/<group id>/polls/<poll id>`): ids, never
  the group secret, which leaves the address bar as soon as an invitation is opened.
- **Device compromise.** Malware on a device, or someone with an unlocked device, can vote as
  its owner.
- **Signatures are not post-quantum.** Confidentiality is (see above), but the ring signatures
  (ristretto255), the Schnorr signatures made with the same key, the blind tickets (BLS12-381) and
  Nostr's event signatures (secp256k1) rely on discrete logarithms and pairings. pqbox has no ring
  or blind signatures, and a member's ristretto key is their identity in every ring, so a
  separate post-quantum signing key would not stop a quantum attacker who can already sign as
  them through the ring. A large quantum computer could therefore forge votes and admissions,
  and break the anonymity of recorded votes. The link secret (in the invitation's `#fragment`)
  is symmetric and unaffected, so content sealed with the link key stays as safe as the link.
- **The invitation link is the group's root.** Anyone holding it reads every event sealed with
  the link key (admissions, requests, rekeys) and, until the first exclusion, all content: the
  post-quantum boxes protect group keys from someone who recorded the traffic without the link.

## Reporting a vulnerability

Please use a private security advisory on GitHub
(`Security` → `Report a vulnerability` in this repository), not a public issue.
