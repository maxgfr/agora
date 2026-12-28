/**
 * One group, live: its sealed events (from the store, the relays and the
 * peers), their verification, the folded view, and what this member does in
 * it. Every sealed event takes the same path whatever brought it: stored,
 * opened if a held key fits (kept for later otherwise), checked, folded.
 */
import { signal } from "@preact/signals";
import { type Issuer, issuerFromSecret, newIssuer, signBlinded, unblind } from "../crypto/blind";
import { keyImage, schnorrVerify } from "../crypto/ristretto";
import {
  boxKeyPair,
  boxOpen,
  type GroupKeys,
  groupKeys,
  open as openSealed,
  seal,
} from "../crypto/seal";
import { type Bytes, fromB64u, fromUtf8, randomBytes, toB64u, toHex, utf8 } from "../lib/bytes";
import type { SignalConfig, TransportFactory } from "../signal/mux";
import { LOG_KIND, NostrTransport } from "../signal/nostr";
import type { TransportStatus, WebSocketCtor } from "../signal/types";
import {
  createAction,
  createAdmit,
  createAgree,
  createGenesis,
  createKeyEvents,
  createPassBatch,
  createPledge,
  createPoll,
  createRequest,
  createRules,
  createVote,
  createVouchEvent,
  createWitness,
  type Known,
  type Me,
  meFromKeys,
  normalizePassword,
  passKey,
  passProof,
  ticketRequest,
} from "./author";
import type { Invitation } from "./codes";
import {
  type Admit,
  type AgoraEvent,
  asCard,
  CONTROL,
  DOMAIN,
  eventId,
  type Genesis,
  MAX_SEEN,
  type MemberCard,
  parseEvent,
  passTag,
  type RequestEvent,
  type RulesEvent,
  requestContext,
  signedMessage,
  type Vouch,
} from "./events";
import { currentRing, fold, type GroupView, type MemberView } from "./group";
import { type Choice, chooseMove, follows, type Move, readMoves } from "./move";
import { vouchQuorum } from "./roster";
import type { Store } from "./store";
import { Swarm, wireId } from "./swarm";
import { type RingCheck, VERDICT_FORMAT, Verifier } from "./verify";

/** What the profile keeps about a group. */
export interface GroupRecord {
  /** Hex group id. */
  id: string;
  secret: string;
  genesisId: string;
  /** Cached for the home screen. */
  name: string;
  /** Seed of our ristretto key in this group. */
  seed: string;
  /** Our pqbox KEM key pair in this group (`pqbox-max`), base64url. */
  box: string;
  boxKey: string;
  memberName?: string;
  /** Organizer keys held on this device (BLS secrets), with how many tickets each signed. */
  organizer?: { secret: string; served: number }[];
  /** Entry passwords made on this device (organizer), to show again. */
  passwords?: { batch: string; codes: string[]; at: number }[];
  /** A blind ticket request waiting for the organizer's answer. */
  ticket?: { issuer: string; factor: string; request: string };
  /** Pseudonyms of the members we asked to vouch for us. */
  asked?: string[];
  /** Keys of newcomers whose request we set aside. */
  dismissed?: string[];
  /** Our admission, ready, published at `at` (a delay unlinks it from the ticket's signing). */
  pendingAdmit?: { at: number; event: string };
  /** This record came from another device of ours: none is published before (see ./kept-merge.ts). */
  admitAfter?: number;
  joinedAt: number;
  /** When this device last had the relays' history (seconds), to ask only for what is newer. */
  syncedAt?: number;
  /**
   * An older group: the founder's `rules` event this device follows, or that its invitation named
   * ("": none; see ./move.ts).
   */
  rules?: string;
  /** Such events this device had heard of before it asked to join. */
  heard?: string[];
  /** Our anonymous events no relay has taken yet (wire ids), sent again until one does. */
  unsent?: string[];
  /** The same for what we sign by name; peers have those at once. */
  unsentNamed?: string[];
  /** Those of another member this device was before: only the network may bring them back. */
  dropped?: string[];
}

/** A newcomer who asked us, by name, to vouch for them (checked: they hold the card's key). */
export interface IncomingRequest {
  card: MemberCard;
  ts: number;
}

export interface NetOptions {
  signal: SignalConfig;
  iceServers: RTCIceServer[];
  /** Force TURN for peer-to-peer links. */
  relayOnly?: boolean;
  /** Tests: no network at all. */
  offline?: boolean;
  factory?: TransportFactory;
  WebSocket?: WebSocketCtor;
  rtc?: typeof RTCPeerConnection;
  ringCheck?: RingCheck;
  /** Random delay before maintenance (rekeys, grants), so members do not all do it at once. */
  maintenanceDelay?: () => number;
  /** Random delay before peers are told of an anonymous event of ours that a relay took. */
  peerDelay?: () => number;
}

export interface SessionHooks {
  /** The record changed, and must be saved: false, perhaps later, if it was not. */
  onRecord(rec: GroupRecord): unknown;
}

/** An older group on its way to the second rules. */
export interface PendingMove {
  id: string;
  /** Keys of the members whose device has not agreed yet. */
  missing: string[];
}

const MIN_DELAY = 1000;
/** How often what no relay took yet is sent again. */
const RETRY_MS = 60_000;
/** How long an event signed by name may be on its way to a relay (it waits 30 s for one to be up). */
const RESEND_MS = 30_000;
/** While a group is small, how long a member waits for the person they let in to show up. */
const PENDING_VOUCH_MS = 10 * 60_000;
/** Events whose author must not show: relays get them first (see `publish`). */
const ANONYMOUS: ReadonlySet<AgoraEvent["t"]> = new Set(["poll", "vote", "action", "pledge"]);

export class GroupSession {
  readonly g: GroupKeys;
  readonly me: Me;
  readonly view = signal<GroupView>();
  readonly peers = signal(0);
  readonly relays = signal<TransportStatus | null>(null);
  readonly verifying = signal<{ done: number; total: number } | null>(null);
  /** Vouches published for our card (while we are not a member yet). */
  readonly vouches = signal<Vouch[]>([]);
  /** Newcomers asking us to vouch for them (only while we are a member). */
  readonly requests = signal<IncomingRequest[]>([]);
  /** Reading this group from the device's storage failed (it still syncs from the network). */
  readonly storageFailed = signal(false);
  /** Our anonymous events waiting for a relay. */
  readonly waiting = signal(0);
  /** The founder's proposal to move this group, while devices are missing. */
  readonly pendingMove = signal<PendingMove | null>(null);
  /** This device cannot tell which list of members is right: a fresh invitation says. */
  readonly doubt = signal(false);
  /** Bumped whenever the record changes (pending ticket, scheduled admission…). */
  readonly recordRev = signal(0);

  private readonly wires = new Map<string, string>();
  private readonly events = new Map<string, AgoraEvent>();
  private readonly sealed = new Set<string>();
  /** A key came that what we could not read was not tried with yet. */
  private newKeys = false;
  private readonly verifier: Verifier;
  private readonly images = new Map<string, string>();
  private readonly boxes = new Map<string, Bytes | null>();
  /** Requests addressed to us, opened once: the card inside, or null if it does not check. */
  private readonly opened = new Map<string, MemberCard | null>();
  private nostr: NostrTransport | null = null;
  private swarm: Swarm | null = null;
  private recomputing = false;
  private again = false;
  private maintenance: ReturnType<typeof setTimeout> | undefined;
  private admitTimer: ReturnType<typeof setTimeout> | undefined;
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private admitting = false;
  /** Wire ids of our anonymous events peers are not told of yet. */
  private readonly held = new Set<string>();
  /** When peers are told of those a relay has. */
  private readonly releases = new Map<string, ReturnType<typeof setTimeout>>();
  /** When those signed by name last went to the relays. */
  private readonly sentAt = new Map<string, number>();
  private relaysUp = 0;
  private retry: ReturnType<typeof setInterval> | undefined;
  private moves: Move[] = [];
  /** What the store held is all in. */
  private loaded = false;
  /** What an invitation opened here says of the list of members, kept until it is needed. */
  private invited: string | undefined;

  constructor(
    public record: GroupRecord,
    private readonly store: Store,
    private readonly net: NetOptions,
    private readonly hooks: SessionHooks,
    verdicts: [string, boolean][] = [],
  ) {
    this.g = groupKeys(fromB64u(record.secret));
    this.me = meFromKeys(
      fromB64u(record.seed),
      { secret: fromB64u(record.box), pub: fromB64u(record.boxKey) },
      record.memberName,
    );
    this.verifier = new Verifier(this.g.groupId, net.ringCheck, verdicts, (id, ok) => {
      void this.store.setVerdict(record.id, id, ok, VERDICT_FORMAT);
    });
    this.view.value = fold(this.g, record.genesisId, this.events, new Set(), this.me);
    for (const id of record.unsent ?? []) this.held.add(id);
    this.waiting.value = this.held.size;
  }

  /** Loads what the store holds, goes online, then checks and folds. */
  async start(): Promise<void> {
    // Storage that fails or hangs must not keep the group offline: go on without it.
    try {
      this.verifier.preload(await this.store.verdicts(this.record.id, VERDICT_FORMAT));
      for (const wire of await this.store.wires(this.record.id)) await this.ingest(wire, false);
    } catch {
      this.storageFailed.value = true;
    }
    this.loaded = true;
    if (!this.net.offline && !this.closed) this.connect();
    await this.recompute();
    this.scheduleAdmit();
  }

  private connect(): void {
    const topic = this.g.topic;
    const cfg = this.net.signal;
    if (cfg.nostr.enabled && cfg.nostr.relays.length > 0) {
      // What could not be read here has to come from the relays, however old.
      const known = this.storageFailed.value ? undefined : this.record.syncedAt;
      const since = known ? Math.max(0, known - 2 * 86_400) : 0;
      this.nostr = new NostrTransport(
        cfg.nostr.relays,
        {
          onEnvelope: (wire) => void this.ingest(wire, true),
          onAccepted: (wire) => void this.accepted(wire),
          onStatus: (s) => {
            this.relays.value = s;
            const up = s.endpoints.filter((e) => e.state === "online").length;
            if (up > this.relaysUp) this.resend();
            this.relaysUp = up;
            if (s.state !== "online") {
              clearTimeout(this.syncTimer);
              this.syncTimer = undefined;
            } else if (!this.syncTimer) {
              // Online for a minute: whatever is older is held.
              this.syncTimer = setTimeout(() => {
                this.updateRecord({ syncedAt: Math.floor(Date.now() / 1000) - 120 });
                this.schedule(); // what waited for it (`tooSoon`)
              }, 60_000);
            }
          },
        },
        {
          kind: LOG_KIND,
          freshKeys: true,
          since: () => since,
          ...(this.net.WebSocket ? { WebSocket: this.net.WebSocket } : {}),
        },
      );
      this.nostr.join(topic);
      this.retry = setInterval(() => this.resend(), RETRY_MS);
    }
    this.swarm = new Swarm(
      this.g,
      {
        have: () => [...this.wires.keys()].filter((id) => !this.held.has(id)),
        wire: (id) => (this.held.has(id) ? undefined : this.wires.get(id)),
        receive: (wire) => void this.ingest(wire, true),
        onPeers: (n) => {
          this.peers.value = n;
        },
      },
      {
        config: cfg,
        iceServers: this.net.iceServers,
        ...(this.net.relayOnly ? { relayOnly: true } : {}),
        ...(this.net.factory ? { factory: this.net.factory } : {}),
        ...(this.net.rtc ? { rtc: this.net.rtc } : {}),
      },
    );
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.maintenance);
    clearTimeout(this.admitTimer);
    clearTimeout(this.syncTimer);
    clearTimeout(this.deadlineTimer);
    clearInterval(this.retry);
    for (const r of this.releases.values()) clearTimeout(r);
    this.nostr?.close();
    this.swarm?.close();
  }

  private updateRecord(
    patch: {
      [K in keyof GroupRecord]?: GroupRecord[K] | undefined;
    },
  ): unknown {
    const next = { ...this.record, ...patch } as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
    this.record = next as unknown as GroupRecord;
    this.recordRev.value++;
    return this.hooks.onRecord(this.record);
  }

  // -------------------------------------------------------------------------
  // Events in

  /** Takes a sealed event from anywhere; true if it was new. */
  async ingest(wire: string, fromNetwork: boolean): Promise<boolean> {
    if (wire.length > 200_000 || !/^[A-Za-z0-9_-]+$/.test(wire)) return false;
    const id = await wireId(wire);
    const { dropped } = this.record;
    if (dropped?.includes(id)) {
      if (!fromNetwork) return false;
      this.updateRecord({ dropped: dropped.filter((x) => x !== id) }); // it did get out
    }
    if (this.wires.has(id)) {
      // Ours, coming back: it is out. Whoever is only connected to us still has to hear of it.
      if (fromNetwork && this.held.has(id)) this.releaseLater(id);
      return false;
    }
    this.wires.set(id, wire);
    if (fromNetwork) {
      // Never waited on: a slow or hung storage must not hold events back.
      this.persist(id, wire);
      // Peers that are online get it at once, even if it is not readable here.
      this.swarm?.broadcast(wire);
    }
    if (this.tryOpen(wire)) this.schedule();
    return true;
  }

  private tryOpen(wire: string): boolean {
    let plain: string;
    try {
      plain = fromUtf8(
        openSealed(this.view.value?.keys ?? new Map(), this.g.groupId, fromB64u(wire)),
      );
    } catch {
      return false; // not readable (yet): kept, retried when a new key arrives
    }
    this.sealed.add(wire);
    let raw: unknown;
    try {
      raw = JSON.parse(plain);
    } catch {
      return false;
    }
    const ev = parseEvent(raw);
    if (!ev) return false;
    const id = eventId(ev);
    if (this.events.has(id)) return false;
    this.events.set(id, ev);
    return true;
  }

  private schedule(): void {
    if (this.recomputing) {
      this.again = true;
      return;
    }
    queueMicrotask(() => void this.recompute());
  }

  private async recompute(): Promise<void> {
    if (this.recomputing) {
      this.again = true;
      return;
    }
    this.recomputing = true;
    try {
      do {
        this.again = false;
        const valid = await this.verifier.run(this.events, {
          onProgress: (done, total) => {
            this.verifying.value = done < total ? { done, total } : null;
          },
          onBatch: (v) => this.show(v),
        });
        this.verifying.value = null;
        this.show(valid);
        // Everything known is in, and it takes the invitation to tell which list is right.
        const pin = this.doubt.value && this.loaded && !this.again ? this.invited : undefined;
        if (pin !== undefined && pin !== this.record.rules) {
          this.updateRecord({ rules: pin });
          this.again = true;
        }
        // New keys: what was unreadable may open now.
        if (this.newKeys) {
          this.newKeys = false;
          for (const wire of this.wires.values())
            if (!this.sealed.has(wire) && this.tryOpen(wire)) this.again = true;
        }
        this.collectVouches(valid);
        this.collectRequests();
        // An admission that was due while we could not tell whose group this is.
        if (this.record.pendingAdmit && !this.admitting) this.scheduleAdmit();
      } while (this.again && !this.closed);
    } finally {
      this.recomputing = false;
    }
    this.planMaintenance();
  }

  /** Folds what is known valid now and shows it. */
  private show(valid: ReadonlySet<string>): GroupView {
    const { follow, doubt } = this.choose(valid);
    const view = fold(
      this.g,
      this.record.genesisId,
      this.events,
      valid,
      this.me,
      Date.now(),
      this.images,
      follow,
      this.boxes,
    );
    // Whoever asked for this view, and even if another key stopped counting at the same time.
    const had = this.view.value?.keys;
    if ([...view.keys.keys()].some((kid) => !had?.has(kid))) {
      this.newKeys = true;
      if (!this.recomputing) this.schedule();
    }
    this.view.value = view;
    this.doubt.value = doubt;
    if (view.me && view.rulesId && this.record.rules !== view.rulesId)
      this.updateRecord({ rules: view.rulesId });
    const founder = view.genesis?.founder.key;
    const last =
      view.rules === 1 && view.members.some((m) => m.key === founder)
        ? this.lastMove(() => true)
        : undefined;
    this.pendingMove.value = last ? { id: last.id, missing: last.missing } : null;
    if (view.genesis && view.genesis.name !== this.record.name)
      this.updateRecord({ name: view.genesis.name });
    this.planDeadline(view);
    return view;
  }

  /** Which rules an older group follows, for this device (see ./move.ts). */
  private choose(valid: ReadonlySet<string>): Choice {
    const { genesisId } = this.record;
    const genesis = this.events.get(genesisId);
    if (genesis?.t !== "genesis" || !valid.has(genesisId)) return { doubt: false };
    const me = this.me.card.key;
    const founder = genesis.founder.key;
    this.moves = readMoves(this.events, valid, founder);
    if (this.moves.length === 0) return { doubt: false };
    const heard = new Set(this.record.heard ?? []);
    const fresh = this.moves.filter((m) => !heard.has(m.id));
    if (fresh.length && heard.size < 64 && !this.askedToJoin())
      this.updateRecord({ heard: [...heard, ...fresh.map((m) => m.id)] });
    return chooseMove({
      moves: this.moves,
      founder,
      me,
      pin: this.record.rules,
      wasMember: (id) => !this.record.heard?.includes(id),
      first: () => {
        // What says which motions it knew of was written after the move.
        const before = [...this.events].filter(
          ([, ev]) => !((ev.t === "poll" || ev.t === "admit") && ev.seen),
        );
        const view = fold(this.g, genesisId, new Map(before), valid, undefined);
        return { members: view.members.map((m) => m.key) };
      },
    });
  }

  /** Whether an admission of ours is out, or we founded the group. */
  private askedToJoin(): boolean {
    const me = this.me.card.key;
    for (const ev of this.events.values()) {
      if (ev.t === "admit" && ev.member.key === me) return true;
      if ((ev.t === "genesis" || ev.t === "genesis/2") && ev.founder.key === me) return true;
    }
    return false;
  }

  /** The last of the founder's proposals that `keep` keeps. */
  private lastMove(keep: (m: Move) => boolean): Move | undefined {
    const some = this.moves.filter(keep);
    return some.find((m) => !some.some((x) => follows(this.moves, x, m)));
  }

  /** What an invitation from this device says. */
  invitation(): Invitation {
    const inv: Invitation = {
      secret: fromB64u(this.record.secret),
      genesisId: this.record.genesisId,
    };
    const view = this.view.value;
    if (view?.rulesId) inv.rules = view.rulesId;
    else if (view?.rules === 1 && !this.doubt.value && this.moves.some((m) => m.inForce))
      inv.rules = "";
    return inv;
  }

  /**
   * A fresh invitation says which list of members to start from, if this device cannot tell: now,
   * or once it has read what it holds and what the others send.
   */
  pinMove(rules: string | undefined): void {
    if (rules === undefined) return;
    this.invited = rules;
    this.schedule();
  }

  /** Whether the founder's proposal is about the members and exclusions this device holds. */
  private matches(view: GroupView, ev: RulesEvent): boolean {
    const shape = (l: readonly { key: string; at: number }[]) =>
      l
        .map((x) => `${x.key}:${x.at}`)
        .sort()
        .join();
    return (
      ev.members.join() === currentRing(view).join() &&
      shape(ev.excluded) ===
        shape(view.excluded.map((m) => ({ key: m.key, at: m.excludedAt as number })))
    );
  }

  /**
   * The founder proposes to move an older group to the second rules, from the members this device
   * sees. It takes effect once the device of each of them agreed, which they do by themselves; if
   * the members change in the meantime, this device proposes again.
   */
  async moveToSecondRules(): Promise<void> {
    const view = this.requireMember();
    if (view.rules === 2 || view.genesis?.founder.key !== this.me.card.key)
      throw new Error("only the founder of an older group can");
    const last = this.lastMove(() => true);
    if (last && this.matches(view, last.ev)) return;
    const excluded = view.excluded.map((m) => ({ key: m.key, at: m.excludedAt as number }));
    await this.publish(
      createRules(this.g, this.me, currentRing(view), excluded, Date.now(), last?.id),
    );
  }

  /**
   * What this device does by itself for a move: agree to it, witness that everyone did, or as the
   * founder propose again.
   */
  private moveStep(
    view: GroupView,
  ): { agree: string } | { witness: string } | "propose" | undefined {
    if (view.rules === 2 || !view.me) return undefined;
    const me = this.me.card.key;
    if (this.doubt.value) {
      // A version of the app followed a move as soon as everyone had agreed to it, and nobody said
      // they saw it. This device was one of them, and followed it: it says so now.
      const was = this.moves.find((m) => m.id === this.record.rules);
      return was?.agreed.has(me) && was.missing.length === 0 && !was.witnessed.has(me)
        ? { witness: was.id }
        : undefined;
    }
    const founder = view.genesis?.founder.key ?? me;
    const last = this.lastMove(() => true);
    const fits = !!last && this.matches(view, last.ev);
    if (last && !fits && founder === me) return "propose";
    // The founder first: only her device knows whether she proposed something else.
    if (last && fits && last.missing.length === 0 && !last.witnessed.has(me))
      if (founder === me || last.witnessed.has(founder)) return { witness: last.id };
    if (founder === me) return undefined;
    // Never two that do not replace each other: that is what keeps devices on the same one.
    const mine = this.lastMove((m) => m.agreed.has(me));
    const next = this.lastMove(
      (m) =>
        !m.agreed.has(me) && this.matches(view, m.ev) && (!mine || follows(this.moves, m, mine)),
    );
    return next && { agree: next.id };
  }

  /** What our vouch says we know, under the second rules. */
  private known(view: GroupView): Known {
    if (view.rules === 1) return {};
    const quorum = view.policy ? vouchQuorum(view.policy) : 0;
    if (view.members.length >= quorum) return { seen: view.motions };
    // The group is too small for the usual count: all of us vouch, and say who we are. One
    // newcomer at a time, or the next one could claim to have come before the last.
    if (this.expected(view) > Date.now()) return { seen: view.motions };
    return { seen: view.motions, of: currentRing(view) };
  }

  /** Until when a small group waits for the newcomer this member vouched for last. */
  private expected(view: GroupView): number {
    const members = new Set(view.members.map((m) => m.key));
    let until = 0;
    for (const ev of this.events.values())
      if (ev.t === "vouch" && ev.by === this.me.card.key && ev.of && !members.has(ev.for.key))
        until = Math.max(until, ev.ts + PENDING_VOUCH_MS);
    return until;
  }

  /**
   * Newcomers this member vouched for while another one was expected, in a group too small for the
   * usual count: they cannot come in with that vouch.
   */
  private postponed(view: GroupView): MemberCard[] {
    if (view.rules === 1 || !view.me || !view.policy) return [];
    if (view.members.length >= vouchQuorum(view.policy)) return [];
    const roster = currentRing(view).join();
    const known = new Set([...view.members, ...view.excluded].map((m) => m.key));
    const cards = new Map<string, MemberCard>();
    const given = new Set<string>();
    for (const ev of this.events.values()) {
      if (ev.t !== "vouch" || ev.by !== this.me.card.key || known.has(ev.for.key)) continue;
      if (ev.of?.join() === roster) given.add(ev.for.key);
      else if (!ev.auto) cards.set(ev.for.key, ev.for);
    }
    return [...cards].filter(([key]) => !given.has(key)).map(([, card]) => card);
  }

  /** Folds again when the next poll or action closes (results, motions take effect then). */
  private planDeadline(view: GroupView): void {
    clearTimeout(this.deadlineTimer);
    const now = Date.now();
    let next = Number.POSITIVE_INFINITY;
    for (const p of view.polls) if (p.poll.closes > now) next = Math.min(next, p.poll.closes);
    for (const a of view.actions) if (a.action.closes > now) next = Math.min(next, a.action.closes);
    // Someone else's turn to come in (see `postponed`).
    const turn = this.postponed(view).length ? this.expected(view) : 0;
    if (turn > now) next = Math.min(next, turn);
    if (!Number.isFinite(next) || this.closed) return;
    // setTimeout holds at most ~24.8 days; a later deadline is planned again on the way.
    this.deadlineTimer = setTimeout(
      () => {
        if (this.recomputing) return;
        this.show(this.verifier.valid(this.events));
        this.planMaintenance();
      },
      Math.min(next - now + 50, 2 ** 31 - 1),
    );
  }

  private collectVouches(valid: ReadonlySet<string>): void {
    const view = this.view.value;
    const known = (v: { seen?: string[] | undefined }) =>
      !v.seen || v.seen.every((m) => view?.knownMotions.has(m));
    // A motion we cannot read yet: it was sealed with a key members only have. We may take someone
    // excluded for a member, so whatever their vouches gave us, we go on with the others'.
    const blind =
      view?.rules === 2 &&
      [...this.events].some(
        ([id, ev]) =>
          ev.t === "vouch" && valid.has(id) && ev.for.key === this.me.card.key && !known(ev),
      );
    if (!view || (view.me && !blind) || this.doubt.value) {
      if (this.vouches.value.length) this.vouches.value = [];
      return;
    }
    const mine = new Map<string, Vouch>();
    const members = new Set(view.members.map((m) => m.key));
    const roster = currentRing(view).join();
    for (const [id, ev] of this.events) {
      if (ev.t !== "vouch" || !valid.has(id) || ev.for.key !== this.me.card.key) continue;
      if (ev.for.box !== this.me.card.box || (ev.for.name ?? "") !== (this.me.card.name ?? ""))
        continue;
      if (!members.has(ev.by)) continue;
      const v: Vouch = { by: ev.by, sig: ev.sig };
      if (view.rules === 2) {
        // Given while the group was moving: it still counts (`oldVouches` in ./roster.ts).
        if (!ev.seen && !view.rulesId) continue;
        if (ev.seen) v.seen = ev.seen;
        if (ev.of) v.of = ev.of;
        if (ev.auto) v.auto = true;
      } else if (ev.seen) continue;
      const had = mine.get(ev.by);
      if (!had || (had.auto && !v.auto) || v.of?.join() === roster) mine.set(ev.by, v);
    }
    const list = [...mine.values()];
    const sigs = (l: readonly Vouch[]) => l.map((v) => v.sig).join();
    if (sigs(list) !== sigs(this.vouches.value)) this.vouches.value = list;
    // Enough vouches: join by ourselves.
    const need = this.vouchesNeeded();
    const small = view.rules === 2 && !!view.policy && need < vouchQuorum(view.policy);
    // The members left may be fewer than we think: they say how many they are.
    const all = (of: string) => list.filter((v) => v.of?.join() === of).length;
    const whole =
      blind && !!view.policy && list.some((v) => v.of && all(v.of.join()) >= v.of.length);
    const ready = whole
      ? true
      : small
        ? list.filter((v) => v.of?.join() === roster).length >= need
        : list.length >= need &&
          list.filter((v) => !v.auto).length >= Math.min(need, view.policy?.vouches ?? 0);
    if (need > 0 && ready && !this.record.pendingAdmit && !this.admitted(list) && !this.tooSoon())
      void this.admitWithVouches();
  }

  private openRequest(id: string, ev: RequestEvent): MemberCard | null {
    if (this.opened.has(id)) return this.opened.get(id) ?? null;
    let card: MemberCard | null = null;
    const plain = boxOpen(this.me.box.secret, fromB64u(ev.box), requestContext(this.g.groupId));
    if (plain) {
      try {
        card = asCard((JSON.parse(fromUtf8(plain)) as { card?: unknown }).card);
      } catch {
        card = null;
      }
      const msg = signedMessage(this.g.groupId, ev);
      if (card && !schnorrVerify(DOMAIN.pop, fromB64u(card.key), msg, fromB64u(ev.sig)))
        card = null;
    }
    this.opened.set(id, card);
    return card;
  }

  private collectRequests(): void {
    const view = this.view.value;
    if (!view?.me) {
      if (this.requests.value.length) this.requests.value = [];
      return;
    }
    const known = new Set([...view.members, ...view.excluded].map((m) => m.key));
    const dismissed = new Set(this.record.dismissed ?? []);
    const vouched = new Set<string>();
    for (const ev of this.events.values())
      if (ev.t === "vouch" && ev.by === this.me.card.key) vouched.add(ev.for.key);
    const out = new Map<string, IncomingRequest>();
    for (const [id, ev] of this.events) {
      if (ev.t !== "request" || ev.to !== this.me.card.box) continue;
      const card = this.openRequest(id, ev);
      if (!card || known.has(card.key) || vouched.has(card.key) || dismissed.has(card.key))
        continue;
      const prev = out.get(card.key);
      if (!prev || ev.ts > prev.ts) out.set(card.key, { card, ts: ev.ts });
    }
    const list = [...out.values()].sort((a, b) => a.ts - b.ts);
    const same =
      list.length === this.requests.value.length &&
      list.every((r, i) => r.card.key === this.requests.value[i]?.card.key);
    if (!same) this.requests.value = list;
  }

  /**
   * Asks the member(s) going by `name` (typed by the newcomer: no list of members is shown)
   * to vouch for us. The newcomer is never told whether that name exists: the request reads
   * as sent either way, so the form cannot be used to find out who is in the group. Returns
   * how many members got it (for tests).
   */
  async requestVouch(name: string): Promise<number> {
    const view = this.view.value;
    const wanted = name.trim().toLocaleLowerCase();
    if (!view || !wanted) return 0;
    const targets = view.members.filter(
      (m) => m.key !== this.me.card.key && m.name?.trim().toLocaleLowerCase() === wanted,
    );
    for (const t of targets) await this.publish(createRequest(this.g, this.me, t));
    // As typed, matched or not.
    const typed = name.trim();
    const asked = (this.record.asked ?? []).filter(
      (n) => n.toLocaleLowerCase() !== typed.toLocaleLowerCase(),
    );
    this.updateRecord({ asked: [...asked, typed] });
    return targets.length;
  }

  /** Sets a newcomer's request aside (on this device). */
  dismissRequest(key: string): void {
    this.updateRecord({ dismissed: [...new Set([...(this.record.dismissed ?? []), key])] });
    this.collectRequests();
  }

  /** Vouches a newcomer needs right now (0 when vouching is off). */
  vouchesNeeded(): number {
    const v = this.view.value;
    if (!v?.policy || v.policy.vouches === 0) return 0;
    const k = v.rules === 2 ? vouchQuorum(v.policy) : v.policy.vouches;
    return Math.min(k, v.members.length);
  }

  /** Whether an admission of ours with these vouches is out already. */
  private admitted(vouches: readonly Vouch[]): boolean {
    for (const ev of this.events.values())
      if (ev.t === "admit" && ev.member.key === this.me.card.key) {
        if (this.view.value?.rules === 1) return true;
        const sigs = new Set(ev.vouches.map((v) => v.sig));
        if (vouches.every((v) => sigs.has(v.sig))) return true;
      }
    return false;
  }

  // -------------------------------------------------------------------------
  // Events out

  async publish(ev: AgoraEvent): Promise<string> {
    if (!CONTROL.has(ev.t)) await this.ensureKey();
    const view = this.view.value;
    const key = CONTROL.has(ev.t) || !view ? this.g.linkKey : view.writeKey;
    const wire = sealEvent(key, this.g.groupId, ev);
    const id = await wireId(wire);
    const evId = eventId(ev);
    // Ours: no need to spend a ring check on it, and it shows at once.
    this.verifier.trust(evId);
    // A peer that gets a vote straight from us knows whose it is, and the same connection carries
    // what we sign by name. So relays get it first (under a key used once), and peers from them;
    // ours are told only once a relay took it, after a while. Without relays (turned off in the
    // settings), peers are the only way out. With relays that are down or refuse, it waits: going
    // to peers by ourselves would let whoever can cut us off from relays see whose votes these are.
    // The member is told, and can choose to (see `sendToPeers`).
    const hide = ANONYMOUS.has(ev.t) && this.nostr !== null;
    let saved: unknown;
    if (hide) {
      this.held.add(id);
      saved = this.updateRecord({ unsent: [...(this.record.unsent ?? []), id] });
      this.count();
    } else if (this.nostr) {
      this.updateRecord({ unsentNamed: [...(this.record.unsentNamed ?? []), id] });
      this.sentAt.set(id, Date.now());
    }
    // Out and kept at once: neither the network nor the storage waits on the other.
    this.nostr?.send(this.g.topic, wire);
    if (!hide) this.swarm?.broadcast(wire);
    // An anonymous one is never kept without the word that peers must not have it.
    const kept = Promise.resolve(saved).then<unknown>(
      (ok) => ok !== false && this.persist(id, wire, true),
    );
    // Shown once it is kept, so that what is seen survives the page; a storage that hangs is not waited for.
    await Promise.race([kept, new Promise((r) => setTimeout(r, 1000))]);
    await this.ingest(wire, false);
    // Other people's events still being checked are folded in as they pass.
    this.show(this.verifier.valid(this.events));
    this.schedule();
    return evId;
  }

  /** A relay took one of our events: peers may hear of it, but not right away. */
  private async accepted(wire: string): Promise<void> {
    const id = await wireId(wire);
    const named = this.record.unsentNamed;
    if (named?.includes(id)) {
      const rest = named.filter((x) => x !== id);
      this.updateRecord({ unsentNamed: rest.length ? rest : undefined });
      this.sentAt.delete(id);
    }
    if (!this.record.unsent?.includes(id)) return;
    this.sent(id);
    this.releaseLater(id);
  }

  /** It is out: whoever is connected to us hears of it after a while. */
  private releaseLater(id: string): void {
    if (this.closed || !this.held.has(id) || this.releases.has(id)) return;
    const delay = this.net.peerDelay?.() ?? 20_000 + Math.random() * 100_000;
    this.releases.set(
      id,
      setTimeout(() => this.release(id), delay),
    );
    this.count();
  }

  private sent(id: string): void {
    if (!this.record.unsent?.includes(id)) return;
    const rest = this.record.unsent.filter((x) => x !== id);
    this.updateRecord({ unsent: rest.length ? rest : undefined });
    this.count();
  }

  /** What neither a relay nor a peer has. */
  private stuck(): string[] {
    return (this.record.unsent ?? []).filter((id) => this.held.has(id) && !this.releases.has(id));
  }

  private count(): void {
    this.waiting.value = this.stuck().length;
  }

  /** Peers may have it from now on, and are told. No relay may have it yet. */
  private release(id: string): void {
    this.releases.delete(id);
    if (!this.held.delete(id)) return;
    this.count();
    if (this.closed) return;
    const wire = this.wires.get(id);
    if (wire) this.swarm?.broadcast(wire);
  }

  /** A relay came online: what none has taken yet goes out again. */
  private resend(): void {
    for (const id of this.record.unsent ?? []) {
      const wire = this.wires.get(id);
      if (wire) this.nostr?.send(this.g.topic, wire);
    }
    const now = Date.now();
    for (const id of this.record.unsentNamed ?? []) {
      const wire = this.wires.get(id);
      // On its way still: relays come online one after the other.
      if (!wire || now - (this.sentAt.get(id) ?? 0) < RESEND_MS) continue;
      this.sentAt.set(id, now);
      this.nostr?.send(this.g.topic, wire);
    }
  }

  /**
   * The member would rather have their waiting votes out than unseen: the members connected to them
   * get them, and can tell whose they are. They still go to a relay as soon as one takes them. What
   * a relay has already is not part of it: peers hear of that later, from anyone.
   */
  sendToPeers(): void {
    for (const id of this.stuck()) this.release(id);
  }

  /**
   * Never writes with a key an excluded member may hold: after an exclusion, makes another first
   * rather than wait for someone else's device to.
   */
  private async ensureKey(): Promise<void> {
    let view = this.refresh();
    if (view.writable) return;
    // Someone made a key that we were not given: ours could go to people they know to be excluded.
    if (view.mayRekey && view.needsRekey) {
      await this.rekey(view);
      view = this.refresh();
    }
    if (!view.writable) throw new Error("a member has to give you the group's key first");
  }

  private async rekey(view: GroupView): Promise<void> {
    const late = new Set(view.lateMembers.map((m) => m.key));
    const to = view.members.filter(
      (m) => m.boxKey && (!late.has(m.key) || m.key === this.me.card.key),
    );
    const out = view.rules === 2 ? view.excluded.map((m) => m.key) : undefined;
    for (const ev of createKeyEvents(this.g, this.me, randomBytes(32), to, Date.now(), out))
      await this.publish(ev);
  }

  /** Folds again: a motion may have closed since. */
  private refresh(): GroupView {
    return this.show(this.verifier.valid(this.events));
  }

  private persist(id: string, wire: string, ours = false): Promise<void> {
    return this.store.addWire(this.record.id, id, wire, ours).catch(() => {
      this.storageFailed.value = true;
    });
  }

  private requireMember() {
    const view = this.refresh();
    if (!view.me) throw new Error("not a member yet");
    return view;
  }

  async vouch(card: MemberCard): Promise<string> {
    const view = this.requireMember();
    const id = await this.publish(
      createVouchEvent(this.g, this.me, card, Date.now(), this.known(view)),
    );
    this.collectRequests();
    return id;
  }

  private async admitWithVouches(): Promise<void> {
    if (this.admitting) return;
    this.admitting = true;
    try {
      await this.publish(
        createAdmit(this.g, this.me, { vouches: this.vouches.value, ...this.cameAfter() }),
      );
    } finally {
      this.admitting = false;
    }
  }

  private seen(): { seen?: string[] } {
    const view = this.view.value;
    return view?.rules === 2 ? { seen: view.motions } : {};
  }

  /**
   * What our admission says it came after: the motions we know of, and those members' devices saw
   * pass that we cannot read before someone gives us the key.
   */
  private cameAfter(): { seen?: string[] } {
    const view = this.view.value;
    if (view?.rules !== 2) return {};
    const members = new Set(view.members.map((m) => m.key));
    const sealed = [...view.witnesses]
      .filter(([id]) => !this.events.has(id))
      .map(([id, by]) => ({ id, by: [...by].filter((k) => members.has(k)).length }))
      .filter((x) => x.by > 0)
      .sort((a, b) => b.by - a.by || (a.id < b.id ? -1 : 1));
    const seen = [...view.motions, ...sealed.map((x) => x.id)];
    return { seen: seen.slice(0, MAX_SEEN).sort() };
  }

  /** Starts a blind ticket request for `issuer` (base64url BLS public key); returns the request. */
  requestTicket(issuer: string): Uint8Array {
    const req = ticketRequest(this.g, this.me);
    this.updateRecord({
      ticket: { issuer, factor: req.factor.toString(16), request: toB64u(req.request) },
    });
    return req.request;
  }

  /**
   * Unblinds the organizer's answer and schedules our admission: after `delayMs` (random by
   * default, so the organizer cannot match the admission to the moment they signed).
   */
  /**
   * Uses an entry password: finds the organizer's batch it belongs to and schedules our
   * admission (after `delayMs`, like a ticket). Throws "unknown" (not a password of this group,
   * or its batch has not arrived yet) or "used".
   */
  async usePassword(text: string, delayMs: number): Promise<void> {
    const password = normalizePassword(text);
    if (!password) throw new Error("unknown");
    const key = toB64u(passKey(this.g, password).pub);
    const found = this.view.value?.passBatches.find((b) => b.batch.keys.includes(key));
    if (!found) throw new Error("unknown");
    const secret = passKey(this.g, password).secret;
    const image = toHex(keyImage(secret, passTag(this.g.groupId, found.id)));
    if (found.spent.has(image)) throw new Error("used");
    const pass = passProof(this.g, this.me, found.batch, found.id, password);
    const at = Date.now() + delayMs;
    const ev = createAdmit(this.g, this.me, { vouches: [], pass }, at);
    this.updateRecord({ pendingAdmit: { at, event: JSON.stringify(ev) } });
    this.scheduleAdmit();
  }

  /** Organizer side: makes `count` one-time entry passwords and publishes their batch. */
  async createPasswords(count: number): Promise<string[]> {
    const org = this.organizer();
    if (!org) throw new Error("not an organizer");
    const { event, passwords } = createPassBatch(this.g, org, count);
    const batch = await this.publish(event);
    this.updateRecord({
      passwords: [...(this.record.passwords ?? []), { batch, codes: passwords, at: event.ts }],
    });
    return passwords;
  }

  async acceptTicket(answer: Uint8Array, delayMs: number): Promise<void> {
    const t = this.record.ticket;
    if (!t) throw new Error("no ticket request");
    const sig = unblind(
      answer,
      BigInt(`0x${t.factor}`),
      this.g.groupId,
      this.me.sign.pub,
      fromB64u(t.issuer),
    );
    const ev = createAdmit(
      this.g,
      this.me,
      { vouches: [], ticket: { issuer: t.issuer, sig: toB64u(sig) } },
      Date.now() + delayMs,
    );
    this.updateRecord({
      ticket: undefined,
      pendingAdmit: { at: Date.now() + delayMs, event: JSON.stringify(ev) },
    });
    this.scheduleAdmit();
  }

  /**
   * Whether we may be admitted already, and hear of it only now: what is stored is not all read, or
   * this device was restored from a backup and has not had the relays' history.
   */
  private tooSoon(): boolean {
    const { admitAfter, syncedAt } = this.record;
    if (this.closed || !this.loaded) return true;
    return !!admitAfter && !syncedAt && !!this.nostr && !this.view.value?.me;
  }

  private scheduleAdmit(): void {
    clearTimeout(this.admitTimer);
    const p = this.record.pendingAdmit;
    if (!p || this.tooSoon()) return;
    this.admitTimer = setTimeout(
      async () => {
        await this.publishPending(p.at);
      },
      Math.max(0, p.at - Date.now(), (this.record.admitAfter ?? 0) - Date.now()),
    );
  }

  /** Publishes a delayed admission now (the newcomer chose not to wait). */
  async admitNow(): Promise<void> {
    const p = this.record.pendingAdmit;
    if (!p) return;
    clearTimeout(this.admitTimer);
    await this.publishPending(Date.now());
  }

  private async publishPending(at: number): Promise<void> {
    const p = this.record.pendingAdmit;
    const held = p && parseEvent(JSON.parse(p.event));
    if (held?.t !== "admit" || this.doubt.value || this.admitting || this.closed) return;
    // Published by another device of ours, or before this one was restored.
    if (this.view.value?.me) {
      this.updateRecord({ pendingAdmit: undefined, admitAfter: undefined });
      return;
    }
    this.admitting = true;
    try {
      await this.publishAdmission(held, at);
    } finally {
      this.admitting = false;
    }
  }

  private async publishAdmission(held: Admit, at: number): Promise<void> {
    // Signed again with the real time, and with the motions known by now.
    const ev = createAdmit(
      this.g,
      this.me,
      {
        vouches: held.vouches,
        ...(held.ticket ? { ticket: held.ticket } : {}),
        ...(held.pass ? { pass: held.pass } : {}),
        ...this.cameAfter(),
      },
      at,
    );
    await this.publish(ev);
    this.updateRecord({ pendingAdmit: undefined, admitAfter: undefined });
  }

  /** Organizer side: signs a blinded request with this device's organizer key. */
  signTicket(request: Uint8Array): Uint8Array {
    const org = this.record.organizer?.[0];
    if (!org) throw new Error("not an organizer");
    const answer = signBlinded(fromB64u(org.secret), request);
    this.updateRecord({
      organizer: [{ ...org, served: org.served + 1 }, ...(this.record.organizer ?? []).slice(1)],
    });
    return answer;
  }

  organizer(): Issuer | null {
    const org = this.record.organizer?.[0];
    return org ? issuerFromSecret(fromB64u(org.secret)) : null;
  }

  addOrganizerKey(secret: Uint8Array): void {
    const pub = toB64u(issuerFromSecret(secret).pub);
    if (!this.view.value?.policy?.issuers.includes(pub))
      throw new Error("not an organizer key of this group");
    this.updateRecord({ organizer: [{ secret: toB64u(secret), served: 0 }] });
  }

  createPoll(opts: {
    q: string;
    options: string[];
    multi: boolean;
    closes: number;
    exclude?: string;
  }): Promise<string> {
    const view = this.requireMember();
    return this.publish(
      createPoll(this.g, this.me, currentRing(view), {
        ...opts,
        ...(opts.exclude ? this.seen() : {}),
      }),
    );
  }

  vote(pollId: string, choice: number[]): Promise<string> {
    const view = this.requireMember();
    const pv = view.polls.find((p) => p.id === pollId);
    if (!pv) throw new Error("unknown poll");
    const seq = pv.mine ? pv.mine.seq + 1 : 0;
    return this.publish(createVote(this.g, this.me, pv.poll, pollId, choice, seq));
  }

  createAction(opts: { title: string; details: string; threshold: number; closes: number }) {
    const view = this.requireMember();
    return this.publish(createAction(this.g, this.me, currentRing(view), opts));
  }

  pledge(actionId: string, on: boolean): Promise<string> {
    const view = this.requireMember();
    const av = view.actions.find((a) => a.id === actionId);
    if (!av) throw new Error("unknown action");
    const seq = av.mine ? av.mine.seq + 1 : 0;
    return this.publish(createPledge(this.g, this.me, av.action, actionId, on, seq));
  }

  // -------------------------------------------------------------------------
  // Maintenance: after an exclusion, a new key; for newcomers, the current key.

  private planMaintenance(): void {
    const view = this.view.value;
    if (!view?.me || this.closed || this.net.offline) return;
    // A member nobody confirmed since an exclusion leaves it to the others.
    if (!view.mayRekey) return;
    if (
      !view.needsRekey &&
      view.needsGrant.length === 0 &&
      view.needsPast.size === 0 &&
      this.toSecond(view).length === 0 &&
      this.toWitness(view).length === 0 &&
      (this.postponed(view).length === 0 || this.expected(view) > Date.now()) &&
      !this.moveStep(view)
    )
      return;
    if (this.maintenance) return;
    // Someone is waiting when all there is to do is to witness a vouch or agree to a move.
    const waited = !view.needsRekey && view.needsGrant.length === 0 && view.needsPast.size === 0;
    const delay =
      this.net.maintenanceDelay?.() ??
      (waited ? 200 + Math.random() * 3000 : MIN_DELAY + Math.random() * 20_000);
    this.maintenance = setTimeout(() => {
      this.maintenance = undefined;
      void this.maintain();
    }, delay);
  }

  /** Runs pending maintenance now (exposed for tests). */
  async maintain(): Promise<void> {
    const view = this.view.value;
    if (!view?.me || this.closed) return;
    if (!view.mayRekey) return;
    // Before any key: until its move is in force again, this device may take someone out for a member.
    const owed = this.doubt.value ? this.moveStep(this.refresh()) : undefined;
    if (owed && owed !== "propose" && "witness" in owed) {
      await this.publish(createWitness(this.g, this.me, owed.witness));
      return;
    }
    if (view.needsRekey) await this.rekey(view);
    else {
      const lacking = new Set([...view.needsGrant.map((m) => m.key), ...view.needsPast.keys()]);
      if (lacking.size)
        await this.grant(
          view,
          view.members.filter((m) => lacking.has(m.key)),
        );
    }
    const step = this.moveStep(this.refresh());
    if (step === "propose") await this.moveToSecondRules();
    else if (step && "agree" in step) await this.publish(createAgree(this.g, this.me, step.agree));
    else if (step) await this.publish(createWitness(this.g, this.me, step.witness));
    for (const id of this.toWitness(this.refresh()))
      await this.publish(createWitness(this.g, this.me, id));
    for (const card of this.toSecond(view)) {
      const seen = this.requireMember().motions;
      await this.publish(createVouchEvent(this.g, this.me, card, Date.now(), { seen, auto: true }));
    }
    const [next] = this.postponed(this.refresh());
    if (next && this.expected(this.refresh()) <= Date.now()) await this.vouch(next);
  }

  /**
   * Exclusions this device saw take effect, and did not say so. Once most devices did, nobody who
   * turns up later without having heard of one can undo it.
   */
  private toWitness(view: GroupView): string[] {
    const me = view.me?.key;
    if (view.rules === 1 || !me) return [];
    return view.polls
      .filter((p) => p.passed && view.knownMotions.has(p.id) && p.poll.ring.includes(me))
      .map((p) => p.id)
      .filter((id) => !view.witnesses.get(id)?.has(me));
  }

  /**
   * Newcomers our device vouches for by itself. Where one member's word is enough to let someone
   * in, the second vouch the rules ask for only witnesses it; and someone let in by a member who
   * was alone gets a second witness too.
   */
  private toSecond(view: GroupView): MemberCard[] {
    if (view.rules === 1 || !view.me || view.members.length < 2) return [];
    const members = new Set(view.members.map((m) => m.key));
    const out = new Set(view.excluded.map((m) => m.key));
    const by = new Map<string, { card: MemberCard; voters: Set<string>; given: boolean }>();
    for (const [id, ev] of this.events) {
      if (ev.t !== "vouch" || !members.has(ev.by) || !this.verifier.verdict(id)) continue;
      const k = `${ev.for.key}:${ev.for.box}:${ev.for.name ?? ""}`;
      const e = by.get(k) ?? { card: ev.for, voters: new Set<string>(), given: false };
      e.voters.add(ev.by);
      if (!ev.auto) e.given = true;
      by.set(k, e);
    }
    const cards: MemberCard[] = [];
    const mine = new Set<string>();
    for (const ev of this.events.values())
      if (ev.t === "vouch" && ev.by === this.me.card.key) mine.add(ev.for.key);
    if (view.policy?.vouches === 1)
      for (const { card, voters, given } of by.values())
        if (
          given &&
          !members.has(card.key) &&
          !out.has(card.key) &&
          !voters.has(this.me.card.key) &&
          voters.size < vouchQuorum(view.policy)
        )
          cards.push(card);
    for (const m of view.members) {
      if (!m.unwitnessed || m.key === this.me.card.key || mine.has(m.key)) continue;
      const card: MemberCard = { key: m.key, box: m.box, ...(m.name ? { name: m.name } : {}) };
      cards.push(card);
    }
    return cards;
  }

  /** Boxes the current key to `to`, saying whom it was made without, and the earlier ones. */
  private async grant(view: GroupView, to: readonly MemberView[]): Promise<void> {
    const { currentKey } = view;
    if (!currentKey) {
      // None to write with, but earlier ones to read with: nothing says these are for writing.
      for (const m of to) {
        const [last, ...rest] = (view.needsPast.get(m.key) ?? [])
          .flatMap((kid) => view.keys.get(kid) ?? [])
          .reverse();
        if (!last) continue;
        const past = new Map([[m.box, rest.reverse()]]);
        for (const ev of createKeyEvents(this.g, this.me, last, [m], Date.now(), undefined, past))
          await this.publish(ev);
      }
      return;
    }
    const out =
      view.rules === 2
        ? [...new Set([...view.currentKeyOut, ...view.excluded.map((m) => m.key)])]
        : undefined;
    const past = new Map<string, Uint8Array[]>();
    for (const m of to) {
      const kids = view.needsPast.get(m.key) ?? [];
      const keys = kids.flatMap((kid) => view.keys.get(kid) ?? []);
      if (keys.length) past.set(m.box, keys);
    }
    for (const ev of createKeyEvents(this.g, this.me, currentKey, to, Date.now(), out, past))
      await this.publish(ev);
  }

  /** Gives the group's key to a member an exclusion did not know of. */
  async giveKey(memberKey: string): Promise<void> {
    const view = this.requireMember();
    const m = view.lateMembers.find((x) => x.key === memberKey);
    if (m) await this.grant(view, [m]);
  }
}

// ---------------------------------------------------------------------------
// New groups

const sealEvent = (key: Uint8Array, groupId: Uint8Array, ev: AgoraEvent): string =>
  toB64u(seal(key, groupId, utf8(JSON.stringify(ev))));

/**
 * A new group's first event, put with what is stored before the group is: whatever becomes of this
 * tab, no device holds the group without it. Its session sends it (`unsentNamed`).
 */
export async function withGenesis(
  record: GroupRecord,
  genesis: Genesis,
  store: Store,
): Promise<GroupRecord> {
  const g = groupKeys(fromB64u(record.secret));
  const wire = sealEvent(g.linkKey, g.groupId, genesis);
  const id = await wireId(wire);
  await store.addWire(record.id, id, wire);
  return { ...record, unsentNamed: [id] };
}

/** A new group: its record (founder's keys, organizer key if asked) and its genesis event. */
export function foundGroup(opts: {
  name: string;
  about: string;
  /** Vouches a newcomer needs (0: no vouching). */
  vouches: number;
  /** Generate an organizer key on this device for blind tickets. */
  organizer: boolean;
  memberName?: string;
  /** Tests: a group as older versions made them. */
  rules?: 1 | 2 | undefined;
}): { record: GroupRecord; genesis: Genesis } {
  const secret = randomBytes(32);
  const g = groupKeys(secret);
  const seed = randomBytes(32);
  const box = boxKeyPair();
  const me = meFromKeys(seed, box, opts.memberName);
  const issuer = opts.organizer ? newIssuer() : null;
  const genesis = createGenesis(g, me, {
    name: opts.name,
    about: opts.about,
    policy: { vouches: opts.vouches, issuers: issuer ? [toB64u(issuer.pub)] : [] },
    ...(opts.rules ? { rules: opts.rules } : {}),
  });
  const record: GroupRecord = {
    id: toHex(g.groupId),
    secret: toB64u(secret),
    genesisId: eventId(genesis),
    name: opts.name,
    seed: toB64u(seed),
    box: toB64u(box.secret),
    boxKey: toB64u(box.pub),
    joinedAt: Date.now(),
  };
  if (opts.memberName) record.memberName = opts.memberName;
  if (issuer) record.organizer = [{ secret: toB64u(issuer.secret), served: 0 }];
  return { record, genesis };
}

/** A record for a group joined from an invitation (its events come from the network). */
export function joinRecord(inv: Invitation, memberName?: string): GroupRecord {
  const box = boxKeyPair();
  const record: GroupRecord = {
    id: toHex(groupKeys(inv.secret).groupId),
    secret: toB64u(inv.secret),
    genesisId: inv.genesisId,
    name: "",
    seed: toB64u(randomBytes(32)),
    box: toB64u(box.secret),
    boxKey: toB64u(box.pub),
    joinedAt: Date.now(),
  };
  if (inv.rules !== undefined) record.rules = inv.rules;
  if (memberName) record.memberName = memberName;
  return record;
}
