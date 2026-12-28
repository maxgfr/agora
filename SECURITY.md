# Security model

## What agora protects

| Property                                                   | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content is private to the group                            | Every event is sealed (pqbox AEAD, XChaCha20-Poly1305) with a key that comes from the invitation's `#fragment` or from a later rekey. Relays and trackers see an opaque tag and ciphertext.                                                                                                                                                                                                                                                                                                                                                                    |
| Recorded traffic stays closed to a future quantum computer | Group keys (after a rekey) and vouch requests are boxed to each member with a [pqbox](https://github.com/maxgfr/pqbox) sealed box, suite `pqbox-max`: ML-KEM-1024 + ECDH P-384 hybrid KEM. A box opens only if both ML-KEM-1024 and P-384 are broken, so recording the relays today ("harvest now, decrypt later") does not give the group keys away later.                                                                                                                                                                                                    |
| One member, one vote                                       | Votes are LSAG ring signatures with a per-poll key image: two votes by one member are recognized, and the later one replaces the earlier.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Nobody knows who voted what                                | The ring signature does not reveal which member of the ring signed (anonymity under DDH in ristretto255). Key images of the same member in two polls are unrelated, so votes cannot be linked across polls. Poll creators are anonymous too.                                                                                                                                                                                                                                                                                                                   |
| Members are real people                                    | Admission requires `k` vouches from current members, or a blind ticket from an organizer of the group.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Asking a member                                            | A newcomer types the member's pseudonym, and the form never says whether it exists (a request always reads as sent): the app never shows the member list to non-members (though anyone holding the link could read the admissions and their names). The request is boxed to that member, so other holders of the link see neither who asks nor whom.                                                                                                                                                                                                           |
| The organizer cannot link a ticket to a vote               | An entry password is proven with a ring signature over its whole batch: the organizer, who knows whom they gave which password, cannot tell which one was used. A scanned ticket is a blind BLS signature: the organizer never sees the member key it certifies. Either way the admission is published after a random delay.                                                                                                                                                                                                                                   |
| Excluded members lose access                               | An exclusion removes the key from future rings and is followed by a new group key boxed to the remaining members only. It takes more than half of the members, whatever ring the motion's author chose, and fixes the roster: nothing dated from before brings the person back.                                                                                                                                                                                                                                                                                |
| Keys at rest                                               | Optional passphrase lock of the profile on the device: pqbox derives a key from the passphrase with Argon2id at pqbox's default costs (64 MiB, 3 passes, 1 lane, run in a worker), then encrypts with pqbox AEAD (XChaCha20-Poly1305). The costs are fixed by the lock's format version (raising them means a new version), never read from the stored data. A poll, an action or a group still being typed is kept in the tab's `sessionStorage` until it is sent or cancelled, never while the lock is on; a choice picked and not sent yet stays in memory. |
| Backup and sync                                            | Off until set up. What leaves the device is one file that [localkeep](https://github.com/maxgfr/localkeep) sealed with pqbox (XChaCha20-Poly1305) under a random key which only the setup code holds; a backup file is sealed under a passphrase of 12 characters or more (Argon2id), and is never made without one. Where the storage is and its token are sealed on the device by a key kept in the profile, so the passphrase lock covers them.                                                                                                             |
| The page itself                                            | Strict CSP (`script-src 'self'`, no inline script or style), Trusted Types, frame busting, a service worker that checks the SHA-256 of every cached file.                                                                                                                                                                                                                                                                                                                                                                                                      |

## What it does not protect

- **Two members who modify the app can still weigh on the roster.** Under the current rules one
  person alone can neither expel anyone, nor come back or undo their exclusion by backdating
  anything (see "Folding" in PROTOCOL.md). But dates are only claims, and two members acting
  together satisfy the rule that two people stand behind each newcomer: an expelled member helped by one who stayed
  can invent members from before the exclusion, enough of them to deny it its majority. Asking
  for more vouches asks for more accomplices.
- **Whoever can let people in alone can outvote the others.** Where one vouch is enough, one member can
  invent members until they are the majority, then exclude anyone; so can an organizer. The founder always can:
  they had the group to themselves at first, and can claim to have let people in back then. Ask for two
  vouches or more, look at who vouched for whom in the Members tab, and exclude such a member in time:
  once they are out, the people only they stand behind count for nothing.
- **A founder who turns against the group can break it, even once excluded.** With a modified app they can sign
  a motion against themselves, over a ring of their own made of people they claim to have let in at the start.
  It fixes the roster too, and puts out members who needed the founder's vouch to come in. Members see it
  happen; the way out is a new group.
- **A motion counts the members there were when it was made**, as those who joined since say so. One
  that stays open for long can be decided by few.
- **An exclusion is safe from newcomers once most devices saw it.** Each device says so by itself when the
  motion passes. Before that, or in a group of three or less, someone who comes in with a ticket or a
  password and says they had not heard of it still counts, and may take its majority away; so can several
  such people sent by an organizer or by someone who holds unused passwords. The person it excluded is
  then in again: exclude them, and the newcomers, once more. Nothing in the events tells such a person from a member the motion left out.
- **Dormant members count.** A motion needs more than half of the members, those who left without
  a word included. A group most of whom are gone can no longer exclude anyone.
- **Groups made with the first rules** keep them until they move (Members tab). Until then, one member
  alone can expel anyone and an expelled member can come back; and an app that is not updated, on the device
  of someone who came in between two exclusions, does not see the second and may hand the new key to who it
  was about. Updated devices notice and change the key again, twice at most: such an app would give out
  each of them. The founder proposes the move, and it takes
  effect once the device of every member agreed, and then most of them saw that they all did, which an
  updated app does by itself. This is on purpose:
  an app that is not updated would keep counting someone expelled as a member and hand them the new key.
  So **one member who never updates keeps the whole group on the first rules**; the others see who is
  missing, and can expel someone who no longer uses the group. A group whose founder left or was expelled
  cannot move: start a new one.
- **Someone let in at the very moment a group moves** by a member whose device had not heard that the move
  took effect is not in for the others until a second member's device vouched for them, which it does by itself. If their
  app is not updated, they have to update it first.
- **Someone who joins a moved group trusts whoever invited them.** The invitation says which list of
  members to start from. An older link does not: if a founder expelled since signed another list, a
  newcomer's device lets nobody in and asks for a fresh link. A founder who was not expelled, and the
  people she made up, can still show a newcomer with an older link a group of their own.
- **An app that runs older code after the move** (an old page brought back on a member's device) can still
  hand a key to someone expelled. The others notice, make a new key within about 20 seconds of one of
  them being online, and give it to that member only when someone confirms. What was written in between
  can be read by the expelled person. Likewise a device that has not heard of an exclusion yet keeps
  writing with the old key.
- **A date still settles what gives nobody a right**, because nothing better exists: a poll or an action
  dated before an exclusion counts (it can be the expelled person's: its signature does not say whose it
  is), and so does a vote dated before a poll closes. For a motion, a "yes" stays, so that nobody undoes an
  exclusion by dating a change of mind; but a missing "yes" from someone in its ring can still turn up
  later and pass it.
- **People expelled who were once a majority together** can vote on as if at that time: a motion dated
  then, that says it knew of no exclusion, passes with more than half of the members of then. Nothing in the
  events tells it from a motion held by the other half of a group that was cut in two.
- **Organizers stay organizers.** Expelling one does not cancel the tickets and entry passwords they can
  sign: they can let themselves in again under another name. Start a new group.
- **Timing can still point at a voter.** Relays get anonymous events first, each under a key used once, and
  members you are connected to only hear of them from there. A relay still sees the IP address an event came
  from, and a member who watches the relays can compare the moment a vote appears with who is online: with
  few people online, that says a lot. With relays turned off in the settings, votes go straight to
  the members connected to you, who can tell they are yours. With relays turned on but down, or refusing,
  votes wait and the group's screen says so: the app does not fall back to peers by itself, or whoever can
  cut you off from relays would see how you vote. You can choose to send them that way.
- **Organizers are trusted in ticket mode.** An organizer can sign tickets for keys they control
  and create fake members. The members list shows how many came in with a ticket, and the
  organizer's desk counts tickets signed, so a group can compare with the people it knows.
  In vouching mode, colluding members can vouch for fake members in the same way.
- **An entry password is a bearer secret.** Whoever types it first gets in, and the person it
  was meant for is then refused: hand it over privately. It is only usable in its own group.
- **The link is read access.** Anyone holding the invitation can read the group's admissions and,
  until the first exclusion, its content. Send it over a channel you trust.
- **Someone let in later can read what was written before**, after an exclusion as before it: members'
  devices give them the earlier keys, without which they could not see who else is out. Until they get
  them (as soon as a member with an updated app is online) they may see someone expelled as a member, and
  cannot write.
- **No coercion resistance.** A member can prove how they voted by revealing their secret key
  (which lets anyone recompute their key image). A coercer standing next to someone can watch
  them vote.
- **Votes in polls that were already open** when someone was excluded still count: they cannot
  be told apart from the others, by design.
- **Metadata.** Relays and trackers see IP addresses, the topic tag, the size bucket and the
  timing of events (the number of events per group, and when). WebRTC peers see each other's IP
  unless "never reveal my IP" (TURN) is on. Using Tor or a VPN hides your address from them.
- **Results depend on what a device received.** Two devices with the same events agree; a relay
  can withhold events (peer-to-peer sync and several relays make this harder).
- **Group size.** Rings are capped at 256 members; a vote then takes about 22 KiB on a relay (see "Sizes" in PROTOCOL.md).
- **Browser history** holds the screens visited (`#/g/<group id>/polls/<poll id>`): ids, never
  the group secret, which leaves the address bar as soon as an invitation is opened.
- **Who has your backup and its key is you.** The setup code of the sync, or a backup file with its
  passphrase, gives your keys to every group: it lets someone read them and vote in your place. Show
  the code to your own devices only, and make the passphrase long. It cannot be taken back: a storage
  with a history (a Git repository) keeps the earlier sealed files too. If one leaked, ask each group
  to let you in again under a new key and to exclude the former one.
- **What the backup says, and does not.** It holds your groups, your keys and an organizer's unused
  passwords, not the groups' names, polls and votes: those come back from the relays and the other
  members, or not at all. It never holds which anonymous events are yours. A vote or a commitment
  changes nothing in it and sends nothing to the storage.
- **Two members of one group on two devices** become one when they are linked: the first who joined.
  A vote the other had cast and that no relay had taken yet is not sent.
- **What the storage sees.** Your account, your IP address, that the file is agora's (its name, the
  message of its commits, the site that asks), its size, and when it changes: when you join, leave or
  found a group, change your name in one, are admitted, make entry passwords, or a group's rules move.
  It also sees each time you open agora, though not each time you come back to it. Someone who has both
  the storage's log and a relay's can compare: a vote that reached the relay a minute after you alone
  opened agora is likely yours. Where this matters, leave the sync off and use a backup file, made
  under a passphrase and sent nowhere by agora.
- **One setup code, one app.** localkeep's setup code can be shared by several apps. Do not share this
  one: another app would keep the same storage token and key on the device outside agora's lock.
- **An older file put back brings back what it held.** Whoever can write to the storage cannot read or
  forge the file, but can restore an earlier one: your devices then find again, without being told,
  the groups you have left since. Leave them again. A group a device still has is not lost by it.
- **On the device**, what localkeep keeps (the storage, its token, safety copies of the groups a sync
  replaced) is sealed under a key held in the profile. For a folder of the device, its name and the
  browser's handle to it are not: only the browser can store them.
- **One member on two devices still has one vote**: both make the same key image. A group left on one
  device is left on the others at their next sync.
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
