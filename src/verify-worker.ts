/**
 * The page's crypto worker: ring signature checks (a backlog of votes in a large group takes
 * seconds) and pqbox's Argon2id for the device lock (a second or two of solid CPU on a phone), both off
 * the page's thread so it stays responsive meanwhile.
 */
import { type ArgonParams, argon2Key } from "./crypto/argon";
import { ringVerify } from "./crypto/ristretto";

type Job =
  | {
      id: number;
      kind: "ring";
      msg: Uint8Array;
      ring: Uint8Array[];
      sig: Uint8Array;
      tag: Uint8Array;
    }
  | { id: number; kind: "argon2"; pass: Uint8Array; salt: Uint8Array; params: ArgonParams };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Job>) => void) | null;
  postMessage(msg: { id: number; ok?: boolean; key?: Uint8Array; error?: string }): void;
};

scope.onmessage = (e) => {
  const j = e.data;
  if (j.kind === "argon2") {
    try {
      scope.postMessage({ id: j.id, key: argon2Key(j.pass, j.salt, j.params) });
    } catch (err) {
      scope.postMessage({ id: j.id, error: String(err) });
    } finally {
      j.pass.fill(0);
    }
    return;
  }
  let ok = false;
  try {
    ok = ringVerify(j.msg, j.ring, j.sig, j.tag);
  } catch {
    ok = false;
  }
  scope.postMessage({ id: j.id, ok });
};
