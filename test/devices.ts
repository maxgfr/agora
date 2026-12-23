/** Simulated devices, some on the published app and some on this one, that pass events by hand. */
import { mock, setSystemTime } from "bun:test";
import * as pqbox from "pqbox";
import { schnorrSign } from "../src/crypto/ristretto";
import { digest, open as openSealed, seal } from "../src/crypto/seal";
import { fromB64u, toB64u, utf8 } from "../src/lib/bytes";
import type { Invitation } from "../src/model/codes";
import { type AgoraEvent, DOMAIN, type MemberCard, signedMessage } from "../src/model/events";
import { foundGroup, type GroupRecord, GroupSession, joinRecord } from "../src/model/session";
import { MemoryStore } from "../src/model/store";
import { FakePC } from "./fake-rtc";
import { GroupSession as OldSession } from "./old/session.js";

// The published app opens every box addressed to it again each time it looks at the group, which took
// most of the time of these tests. The same secret and the same box always give the same key.
const openBox = pqbox.open;
const opened = new WeakMap<Uint8Array, Map<string, Uint8Array>>();
const openOnce: typeof pqbox.open = (secret, box, ...rest) => {
  if (rest.length) return openBox(secret, box, ...rest);
  const known = opened.get(secret) ?? new Map<string, Uint8Array>();
  opened.set(secret, known);
  const id = Buffer.from(box).toString("latin1");
  const plain = known.get(id) ?? openBox(secret, box);
  known.set(id, plain);
  return plain.slice();
};
mock.module("pqbox", () => ({ ...pqbox, open: openOnce }));

export type App = "old" | "new";
export interface Device {
  name: string;
  app: App;
  s: GroupSession;
  store: MemoryStore;
}

/**
 * Every key, nonce and id is drawn from `seed` until the returned function is called: which of two
 * events comes first often depends on their ids, so a history is only the same with the same ones.
 */
export function drawFrom(seed: string): () => void {
  const real = crypto.getRandomValues;
  let block = new Uint8Array(0);
  let n = 0;
  crypto.getRandomValues = ((out: Uint8Array) => {
    const bytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    for (let i = 0; i < bytes.length; i++) {
      if (block.length === 0) block = digest(utf8(`${seed}:${n++}`));
      bytes[i] = block[0] as number;
      block = block.subarray(1);
    }
    return out;
  }) as typeof crypto.getRandomValues;
  return () => {
    crypto.getRandomValues = real;
  };
}

/** A clock the tests move: `Date.now()` follows it. */
export class Clock {
  now = Date.UTC(2027, 0, 1);
  constructor() {
    this.pass(0);
  }
  pass(ms: number): void {
    this.now += ms;
    setSystemTime(this.now);
  }
}

interface Insides {
  recomputing: boolean;
  recompute(): Promise<void>;
}

/** Waits until the device has checked and folded everything it holds, at the present time. */
export async function idle(d: Device): Promise<void> {
  const inside = d.s as unknown as Insides;
  for (let i = 0; i < 2; i++) {
    await Bun.sleep(0);
    while (inside.recomputing) await Bun.sleep(1);
    await inside.recompute();
  }
}

export async function start(
  app: App,
  record: GroupRecord,
  name: string,
  store = new MemoryStore(),
  /** What the member does before the app has read what it stores. */
  early: (s: GroupSession) => void = () => {},
): Promise<Device> {
  const Session = app === "old" ? OldSession : GroupSession;
  const s = new Session(
    record,
    store,
    {
      signal: { nostr: { enabled: false, relays: [] }, torrent: { enabled: false, trackers: [] } },
      iceServers: [],
      rtc: FakePC,
      offline: true,
    },
    { onRecord: () => {} },
  );
  const d = { name, app, s, store };
  const started = s.start();
  early(s);
  await started;
  return d;
}

export async function give(from: Device, to: Device, order?: (wires: string[]) => string[]) {
  const id = from.s.record.id;
  const has = to.store.groups.get(id)?.wires;
  const wires = [...(from.store.groups.get(id)?.wires ?? [])]
    .filter(([wireId]) => !has?.has(wireId))
    .map(([, wire]) => wire);
  for (const w of order ? order(wires) : wires) await to.s.ingest(w, true);
}

/** What a modified app can say: that it saw a result, whatever happened. */
export async function claim(d: Device, of: string): Promise<void> {
  const { g, me } = d.s;
  const ev = { t: "witness", ts: Date.now(), of, by: me.card.key, sig: "" } as AgoraEvent;
  ev.sig = toB64u(schnorrSign(DOMAIN.pop, me.sign.secret, signedMessage(g.groupId, ev)));
  await d.s.ingest(toB64u(seal(g.linkKey, g.groupId, utf8(JSON.stringify(ev)))), true);
  await idle(d);
}

export const names = (d: Device) =>
  d.s.view.value?.members
    .map((m) => m.name)
    .sort()
    .join();
export const excluded = (d: Device) =>
  d.s.view.value?.excluded
    .map((m) => m.name)
    .sort()
    .join();
export const titles = (d: Device) => d.s.view.value?.actions.map((a) => a.action.title) ?? [];

export class Group {
  readonly all: Device[] = [];
  private constructor(
    readonly clock: Clock,
    readonly inv: Invitation,
  ) {}

  static async found(
    name: string,
    o: { app?: App; vouches?: number; rules?: 1 | 2; tickets?: boolean } = {},
  ) {
    const clock = new Clock();
    const { record, genesis } = foundGroup({
      name: "G",
      about: "",
      vouches: o.vouches ?? 1,
      organizer: !!o.tickets,
      memberName: name,
      rules: o.rules,
    });
    const group = new Group(clock, {
      secret: fromB64u(record.secret),
      genesisId: record.genesisId,
    });
    const d = await start(o.app ?? "new", record, name);
    await d.s.publish(genesis);
    group.all.push(d);
    return group;
  }

  d(name: string): Device {
    const d = this.all.find((x) => x.name === name);
    if (!d) throw new Error(`no ${name}`);
    return d;
  }

  /** Every device gets what the others hold. */
  async sync(among: readonly Device[] = this.all): Promise<void> {
    for (let round = 0; round < 2; round++) {
      for (const from of among) for (const to of among) if (from !== to) await give(from, to);
      for (const d of among) await idle(d);
    }
  }

  /** Devices do what they do by themselves, and pass it on, until nothing more happens. */
  async settle(among: readonly Device[] = this.all, max = 14): Promise<number> {
    const count = async () => {
      let n = 0;
      for (const d of among) n += (await d.store.wires(d.s.record.id)).length;
      return n;
    };
    for (let round = 0; round < max; round++) {
      await this.sync(among);
      const before = await count();
      // One after the other: random delays keep devices from all acting at once.
      for (const d of among) {
        this.clock.pass(50);
        await d.s.maintain();
        await idle(d);
        for (const to of among) if (to !== d) await give(d, to);
      }
      await this.sync(among);
      if ((await count()) === before) return round;
    }
    throw new Error("the devices never settle");
  }

  async add(name: string, app: App = "new", inv = this.inv): Promise<Device> {
    const d = await start(app, joinRecord(inv, name), name);
    this.all.push(d);
    return d;
  }

  async join(name: string, by: string[], app: App = "new"): Promise<Device> {
    const d = await this.add(name, app);
    await this.sync();
    for (const v of by) await this.d(v).s.vouch(d.s.me.card);
    await this.settle();
    return d;
  }

  /** A device comes in with a ticket from the founder, knowing only what it holds by then. */
  async ticket(d: Device): Promise<void> {
    const issuer = d.s.view.value?.policy?.issuers[0] as string;
    const answer = (this.all[0] as Device).s.signTicket(d.s.requestTicket(issuer));
    await d.s.acceptTicket(answer, 3_600_000);
    await d.s.admitNow();
    await idle(d);
  }

  /** The same device after its app was updated (or opened again). */
  async restart(name: string, app: App, early?: (s: GroupSession) => void): Promise<Device> {
    const old = this.d(name);
    old.s.close();
    const d = await start(app, old.s.record, name, old.store, early);
    this.all[this.all.indexOf(old)] = d;
    return d;
  }

  async motion(author: string, target: string, yes: string[], ms = 60_000): Promise<string> {
    const card = this.d(target).s.me.card as MemberCard;
    const id = await this.d(author).s.createPoll({
      q: `Exclude ${target}?`,
      options: ["yes", "no"],
      multi: false,
      closes: Date.now() + ms,
      exclude: card.key,
    });
    await this.sync();
    for (const v of yes) await this.d(v).s.vote(id, [0]);
    await this.sync();
    return id;
  }

  async exclude(target: string, yes: string[]): Promise<void> {
    await this.motion(yes[0] as string, target, yes);
    this.clock.pass(61_000);
    for (const d of this.all) await idle(d);
  }

  async write(who: string, title: string): Promise<string> {
    return this.d(who).s.createAction({
      title,
      details: "",
      threshold: 1,
      closes: Date.now() + 3_600_000,
    });
  }

  close(): void {
    for (const d of this.all) d.s.close();
    setSystemTime();
  }
}

/** Whether this device holds a key that opens `wire`. */
export function opens(d: Device, wire: string): boolean {
  try {
    openSealed(d.s.view.value?.keys ?? new Map(), d.s.g.groupId, fromB64u(wire));
    return true;
  } catch {
    return false;
  }
}
