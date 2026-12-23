/**
 * Signature checks, one event at a time, with the verdicts cached: a ring
 * signature over 256 members costs about 130 ms, so each is checked once per
 * device. Ring checks can be handed to a worker (`ringCheck`), so the page
 * stays responsive while a large backlog is verified.
 */
import { issuerVerify, verifyTicket } from "../crypto/blind";
import { ringVerify, schnorrVerify } from "../crypto/ristretto";
import { isBoxKey } from "../crypto/seal";
import { fromB64u } from "../lib/bytes";
import {
  type AgoraEvent,
  createTag,
  DOMAIN,
  type MemberCard,
  matchesCard,
  passMessage,
  passTag,
  pledgeTag,
  signedMessage,
  validChoice,
  voteTag,
  vouchMessage,
} from "./events";

export type Lookup = (id: string) => AgoraEvent | undefined;

export interface RingJob {
  msg: Uint8Array;
  ring: Uint8Array[];
  sig: Uint8Array;
  tag: Uint8Array;
}

export type RingCheck = (job: RingJob) => Promise<boolean>;

/** Longest stretch of checking before the page gets the main thread back. */
const SLICE_MS = 120;

export const inlineRingCheck: RingCheck = async (j) => ringVerify(j.msg, j.ring, j.sig, j.tag);

const keys = (ring: readonly string[]) => ring.map((k) => fromB64u(k));

/** A published pqbox KEM key: well formed, and the one the card names. */
const boxKeyOk = (card: MemberCard, boxKey: string) =>
  matchesCard(card, boxKey) && isBoxKey(fromB64u(boxKey));

/**
 * The ring signature an event carries, as a job, or a synchronous verdict for
 * events that need none; `"pending"` while the poll or action it refers to is missing.
 */
export function plan(
  groupId: Uint8Array,
  ev: AgoraEvent,
  lookup: Lookup,
): RingJob | boolean | "pending" {
  try {
    const msg = signedMessage(groupId, ev);
    const sig = fromB64u(ev.sig);
    switch (ev.t) {
      case "genesis":
      case "genesis/2":
        return (
          schnorrVerify(DOMAIN.pop, fromB64u(ev.founder.key), msg, sig) &&
          boxKeyOk(ev.founder, ev.boxKey)
        );
      case "request":
        // Its signer is inside the box: the recipient checks it (session.ts), nobody else can.
        return true;
      case "vouch":
        return schnorrVerify(DOMAIN.vouch, fromB64u(ev.by), vouchMessage(groupId, ev.for, ev), sig);
      case "rules":
      case "agree":
      case "witness":
        return schnorrVerify(DOMAIN.pop, fromB64u(ev.by), msg, sig);
      case "admit": {
        if (!schnorrVerify(DOMAIN.pop, fromB64u(ev.member.key), msg, sig)) return false;
        if (!boxKeyOk(ev.member, ev.boxKey)) return false;
        for (const v of ev.vouches) {
          const vm = vouchMessage(groupId, ev.member, v);
          if (!schnorrVerify(DOMAIN.vouch, fromB64u(v.by), vm, fromB64u(v.sig))) return false;
        }
        if (ev.ticket) {
          const t = ev.ticket;
          if (!verifyTicket(fromB64u(t.sig), groupId, fromB64u(ev.member.key), fromB64u(t.issuer)))
            return false;
        }
        if (ev.pass) {
          const batch = lookup(ev.pass.batch);
          if (!batch) return "pending";
          if (batch.t !== "passes") return false;
          return {
            msg: passMessage(groupId, ev.member),
            ring: keys(batch.keys),
            sig: fromB64u(ev.pass.sig),
            tag: passTag(groupId, ev.pass.batch),
          };
        }
        return true;
      }
      case "passes":
        return issuerVerify(fromB64u(ev.issuer), msg, sig);
      case "key":
        return schnorrVerify(DOMAIN.key, fromB64u(ev.by), msg, sig);
      case "poll":
      case "action":
        return { msg, ring: keys(ev.ring), sig, tag: createTag(ev.nonce) };
      case "vote": {
        const poll = lookup(ev.poll);
        if (!poll) return "pending";
        if (poll.t !== "poll" || !validChoice(poll, ev.choice)) return false;
        return { msg, ring: keys(poll.ring), sig, tag: voteTag(groupId, ev.poll) };
      }
      case "pledge": {
        const action = lookup(ev.action);
        if (!action) return "pending";
        if (action.t !== "action") return false;
        return { msg, ring: keys(action.ring), sig, tag: pledgeTag(groupId, ev.action) };
      }
    }
  } catch {
    return false;
  }
}

/**
 * What stored verdicts are about. An app stores a verdict on what it understands of an event: one
 * that does not know a new field finds a good signature bad, or a bad one good. Raise this whenever
 * the message a signature covers, or an event's meaning, changes: verdicts of another format are
 * not read, and everything is checked again.
 */
export const VERDICT_FORMAT = 2;

export class Verifier {
  private readonly verdicts = new Map<string, boolean>();

  constructor(
    private readonly groupId: Uint8Array,
    private readonly ringCheck: RingCheck = inlineRingCheck,
    initial: Iterable<[string, boolean]> = [],
    private readonly onVerdict?: (id: string, ok: boolean) => void,
  ) {
    for (const [id, ok] of initial) this.verdicts.set(id, ok);
  }

  /** Known verdict, or undefined if not checked yet. */
  verdict(id: string): boolean | undefined {
    return this.verdicts.get(id);
  }

  /** Verdicts read back from the store. */
  preload(entries: Iterable<[string, boolean]>): void {
    for (const [id, ok] of entries) if (!this.verdicts.has(id)) this.verdicts.set(id, ok);
  }

  /** Marks our own event valid without checking it: we just signed it. */
  trust(id: string): void {
    if (this.verdicts.has(id)) return;
    this.verdicts.set(id, true);
    this.onVerdict?.(id, true);
  }

  /** The ids of `events` known valid right now (without checking anything new). */
  valid(events: ReadonlyMap<string, AgoraEvent>): Set<string> {
    const valid = new Set<string>();
    for (const [id] of events) if (this.verdicts.get(id)) valid.add(id);
    return valid;
  }

  /**
   * Checks every event not checked yet; resolves to the ids found valid. A long backlog is
   * checked in slices: between two, the page gets the main thread back, and `onBatch` gets
   * the ids valid so far (so the screen fills in as verification goes, instead of waiting).
   */
  async run(
    events: ReadonlyMap<string, AgoraEvent>,
    opts: {
      onProgress?: (done: number, total: number) => void;
      onBatch?: (valid: Set<string>) => void;
    } = {},
  ): Promise<Set<string>> {
    const lookup: Lookup = (id) => events.get(id);
    const todo = [...events].filter(([id]) => !this.verdicts.has(id));
    let done = 0;
    let slice = performance.now();
    for (const [id, ev] of todo) {
      const p = plan(this.groupId, ev, lookup);
      if (p === "pending") continue;
      const ok = typeof p === "boolean" ? p : await this.ringCheck(p).catch(() => false);
      this.verdicts.set(id, ok);
      this.onVerdict?.(id, ok);
      opts.onProgress?.(++done, todo.length);
      if (performance.now() - slice > SLICE_MS) {
        opts.onBatch?.(this.valid(events));
        await new Promise((r) => setTimeout(r, 0));
        slice = performance.now();
      }
    }
    return this.valid(events);
  }
}
