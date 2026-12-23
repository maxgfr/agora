import { describe, expect, test } from "bun:test";
import { argon2id } from "@noble/hashes/argon2.js";
import { fromHex, randomBytes, toHex, utf8 } from "../lib/bytes";
import { ARGON, argon2Key, newSalt } from "./argon";
import {
  blindRequest,
  issuerFromSecret,
  issuerSign,
  issuerVerify,
  newIssuer,
  signBlinded,
  unblind,
  verifyTicket,
} from "./blind";
import {
  type KeyPair,
  keyImage,
  keyPairFromSeed,
  ringImage,
  ringSigLen,
  ringSign,
  ringVerify,
  schnorrSign,
  schnorrVerify,
} from "./ristretto";
import {
  BOX_KEY_LEN,
  boxKeyPair,
  boxOpen,
  boxSeal,
  envelopeKeyId,
  groupKeys,
  isBoxKey,
  keyId,
  MAX_PLAINTEXT,
  open,
  pad,
  seal,
  unpad,
  VERSION,
} from "./seal";
import { lock, newVaultKey, openVault, sealVault, unlock, VAULT_VERSION } from "./vault";

const members = Array.from({ length: 6 }, () => keyPairFromSeed(randomBytes(32)));
const ring = members.map((m) => m.pub);

describe("schnorr", () => {
  test("signs and verifies", () => {
    const m = members[0] as (typeof members)[number];
    const sig = schnorrSign("d", m.secret, utf8("hello"));
    expect(schnorrVerify("d", m.pub, utf8("hello"), sig)).toBe(true);
    expect(schnorrVerify("d", m.pub, utf8("hellO"), sig)).toBe(false);
    expect(schnorrVerify("other", m.pub, utf8("hello"), sig)).toBe(false);
    expect(
      schnorrVerify("d", (members[1] as (typeof members)[number]).pub, utf8("hello"), sig),
    ).toBe(false);
  });
});

describe("lsag", () => {
  const msg = utf8("vote: option 2");
  const tag = utf8("poll-1");

  test("any member signs, every position verifies", () => {
    for (let i = 0; i < members.length; i++) {
      const sig = ringSign(msg, ring, i, (members[i] as (typeof members)[number]).secret, tag);
      expect(sig.length).toBe(ringSigLen(ring.length));
      expect(ringVerify(msg, ring, sig, tag)).toBe(true);
    }
  });

  test("rejects a tampered message, ring, tag or signature", () => {
    const sig = ringSign(msg, ring, 2, (members[2] as (typeof members)[number]).secret, tag);
    expect(ringVerify(utf8("vote: option 3"), ring, sig, tag)).toBe(false);
    expect(ringVerify(msg, [...ring].reverse(), sig, tag)).toBe(false);
    expect(ringVerify(msg, ring, sig, utf8("poll-2"))).toBe(false);
    const other = keyPairFromSeed(randomBytes(32));
    expect(ringVerify(msg, [...ring.slice(0, 5), other.pub], sig, tag)).toBe(false);
    for (const at of [0, 40, sig.length - 1]) {
      const bad = Uint8Array.from(sig);
      bad[at] = (bad[at] as number) ^ 1;
      expect(ringVerify(msg, ring, bad, tag)).toBe(false);
    }
  });

  test("refuses to sign for a key outside the ring", () => {
    const other = keyPairFromSeed(randomBytes(32));
    expect(() => ringSign(msg, ring, 0, other.secret, tag)).toThrow();
  });

  test("same key and tag: same image; another tag: unrelated image", () => {
    const x = (members[3] as (typeof members)[number]).secret;
    const a = ringImage(ringSign(utf8("a"), ring, 3, x, tag));
    const b = ringImage(ringSign(utf8("b"), ring, 3, x, tag));
    const c = ringImage(ringSign(utf8("a"), ring, 3, x, utf8("poll-2")));
    const d = ringImage(
      ringSign(utf8("a"), ring, 4, (members[4] as (typeof members)[number]).secret, tag),
    );
    expect(toHex(a)).toBe(toHex(b));
    expect(toHex(a)).not.toBe(toHex(c));
    expect(toHex(a)).not.toBe(toHex(d));
  });

  test("a ring of one works", () => {
    const m = members[0] as (typeof members)[number];
    const sig = ringSign(msg, [m.pub], 0, m.secret, tag);
    expect(ringVerify(msg, [m.pub], sig, tag)).toBe(true);
  });
});

describe("blind tickets", () => {
  const groupId = randomBytes(16);
  const key = (members[0] as (typeof members)[number]).pub;

  test("the organizer signs blind, the ticket verifies", () => {
    const issuer = newIssuer();
    const req = blindRequest(groupId, key);
    const answer = signBlinded(issuer.secret, req.request);
    const ticket = unblind(answer, req.factor, groupId, key, issuer.pub);
    expect(verifyTicket(ticket, groupId, key, issuer.pub)).toBe(true);
    // What the organizer saw is neither the ticket nor the message.
    expect(toHex(req.request)).not.toBe(toHex(ticket));
    expect(toHex(answer)).not.toBe(toHex(ticket));
  });

  test("a ticket is bound to its key, group and organizer", () => {
    const issuer = newIssuer();
    const req = blindRequest(groupId, key);
    const ticket = unblind(
      signBlinded(issuer.secret, req.request),
      req.factor,
      groupId,
      key,
      issuer.pub,
    );
    const other = (members[1] as (typeof members)[number]).pub;
    expect(verifyTicket(ticket, groupId, other, issuer.pub)).toBe(false);
    expect(verifyTicket(ticket, randomBytes(16), key, issuer.pub)).toBe(false);
    expect(verifyTicket(ticket, groupId, key, newIssuer().pub)).toBe(false);
  });

  test("an answer from the wrong organizer is refused", () => {
    const req = blindRequest(groupId, key);
    const answer = signBlinded(newIssuer().secret, req.request);
    expect(() => unblind(answer, req.factor, groupId, key, newIssuer().pub)).toThrow();
  });
});

describe("answers of @noble/curves 2.4.0", () => {
  // Devices on another version have to give and accept the same keys, tickets and votes.
  const made = {
    member: "42affe5b9e2746347e28a40e90c389acf1cb80391c11dd4e2c47c8079e941e7b",
    issuer:
      "8107aad1d722b74d1955f000f764b907aebc9fd0003cdc0db16ce57028e0417257abc93cdbd29bbeae81d85c29df2c4200c75b6acd7e2ad2ed48092947c7659d3fd7c5dae9340f1ed804b73417aaaf06f6bf985c8ff49c103482b606bf57042f",
    ticket:
      "8c27ed08b1f5916ad3fcaf1c84fc8416730129a9a16b2754d3853e24aeb1b56b9e3ec2654ad9a83d5c23401ecb4e0080",
    vouch:
      "a8e56ae30387659b0c169d390751bb5f33947f9d7e59f4f2e9b6b34d367e7ddb366a5efc968a4cc9d9eeaca49bcbbb9e",
    image: "c8868c2f1dbb7a419d76c4ac1636ac8f2304a06e85f674ca8a3c936d9921d136",
    ring: "c8868c2f1dbb7a419d76c4ac1636ac8f2304a06e85f674ca8a3c936d9921d13657307cad9145f7713f667ab6f5decd9278334592ded4e975b804cd2a2ec73c093d21991f51790611816ab948011b35a744608d93defcd4182517905147498c09cecfabba0cf2d7456e1c22711459140da0b39b07695a1eaf30dc21f86e6dda0067c10d7de0b0dbd1d1208963032617c5bc2942e337beaa1424123cfcb38e6a0d",
    schnorr:
      "2e8a2fed64c7e72231c2ccfc16f6dc2ed2186507eb20c786392b2d61c5f4d61af21fe5af07c4b03aba4a8bad797bed2b74d32a281d2173836164d50cef17210a",
  };
  const issuerSecret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const groupId = new Uint8Array(16).fill(7);
  const [one, two, three] = [utf8("one"), utf8("two"), utf8("three")].map(keyPairFromSeed) as [
    KeyPair,
    KeyPair,
    KeyPair,
  ];
  const tag = utf8("poll");
  const msg = utf8("yes");

  test("the same inputs give the same keys, ticket, vouch and key image", () => {
    expect(toHex(two.pub)).toBe(made.member);
    expect(toHex(issuerFromSecret(issuerSecret).pub)).toBe(made.issuer);
    const req = blindRequest(groupId, two.pub);
    const answer = signBlinded(issuerSecret, req.request);
    const ticket = unblind(answer, req.factor, groupId, two.pub, fromHex(made.issuer));
    expect(toHex(ticket)).toBe(made.ticket);
    expect(toHex(issuerSign(issuerSecret, msg))).toBe(made.vouch);
    expect(toHex(keyImage(two.secret, tag))).toBe(made.image);
  });

  test("its signatures verify", () => {
    const issuer = fromHex(made.issuer);
    expect(verifyTicket(fromHex(made.ticket), groupId, two.pub, issuer)).toBe(true);
    expect(issuerVerify(issuer, msg, fromHex(made.vouch))).toBe(true);
    expect(ringVerify(msg, [one.pub, two.pub, three.pub], fromHex(made.ring), tag)).toBe(true);
    expect(schnorrVerify("d", two.pub, msg, fromHex(made.schnorr))).toBe(true);
  });
});

describe("seal (pqbox AEAD)", () => {
  const g = groupKeys(randomBytes(32));
  const keys = new Map([[keyId(g.linkKey), g.linkKey]]);

  test("derives distinct group values from the secret, deterministically", () => {
    const again = groupKeys(g.secret);
    expect(again).toEqual(g);
    expect(g.groupId.length).toBe(16);
    const hexes = [g.groupId, g.topic, g.signalTopic, g.linkKey].map(toHex);
    expect(new Set(hexes).size).toBe(4);
    expect(toHex(groupKeys(randomBytes(32)).linkKey)).not.toBe(toHex(g.linkKey));
  });

  test("seals and opens, under the key named in the header", () => {
    const sealed = seal(g.linkKey, g.groupId, utf8("hello"));
    expect(sealed[0]).toBe(VERSION);
    expect(envelopeKeyId(sealed)).toBe(keyId(g.linkKey));
    expect(new TextDecoder().decode(open(keys, g.groupId, sealed))).toBe("hello");
    // Two seals of the same plaintext differ (random nonce).
    expect(toHex(seal(g.linkKey, g.groupId, utf8("hello")))).not.toBe(toHex(sealed));
  });

  test("refuses a wrong key, another group, or any tampering", () => {
    const sealed = seal(g.linkKey, g.groupId, utf8("hello"));
    expect(() => open(new Map(), g.groupId, sealed)).toThrow();
    // A wrong key filed under the right id.
    expect(() => open(new Map([[keyId(g.linkKey), randomBytes(32)]]), g.groupId, sealed)).toThrow();
    expect(() => open(keys, randomBytes(16), sealed)).toThrow();
    for (const at of [0, 1, 9, 20, sealed.length - 1]) {
      const bad = Uint8Array.from(sealed);
      bad[at] = (bad[at] as number) ^ 1;
      expect(() => open(keys, g.groupId, bad)).toThrow();
    }
    expect(() => open(keys, g.groupId, sealed.subarray(0, 40))).toThrow();
  });

  test("refuses a plaintext over the limit", () => {
    expect(() => seal(g.linkKey, g.groupId, new Uint8Array(MAX_PLAINTEXT + 1))).toThrow();
  });

  test("pads to power-of-two buckets", () => {
    expect(pad(utf8("x")).length).toBe(256);
    expect(pad(new Uint8Array(300)).length).toBe(512);
    expect(new TextDecoder().decode(unpad(pad(utf8("abc"))))).toBe("abc");
    const bad = pad(utf8("abc"));
    bad[bad.length - 1] = 1;
    expect(() => unpad(bad)).toThrow();
  });
});

describe("boxes (pqbox sealed boxes, pqbox-max)", () => {
  const a = boxKeyPair();
  const b = boxKeyPair();

  test("a box key is a pqbox-max KEM public key", () => {
    expect(a.pub.length).toBe(BOX_KEY_LEN);
    expect(isBoxKey(a.pub)).toBe(true);
    expect(isBoxKey(randomBytes(BOX_KEY_LEN))).toBe(false);
    expect(isBoxKey(a.pub.subarray(1))).toBe(false);
    expect(toHex(a.pub)).not.toBe(toHex(b.pub));
  });

  test("round trip for the recipient", () => {
    const key = randomBytes(32);
    const box = boxSeal(a.pub, key, utf8("ctx"));
    expect(boxOpen(a.secret, box, utf8("ctx"))).toEqual(key);
  });

  test("opens only for its recipient and its context", () => {
    const box = boxSeal(a.pub, utf8("key"), utf8("ctx"));
    expect(boxOpen(b.secret, box, utf8("ctx"))).toBeNull();
    expect(boxOpen(a.secret, box, utf8("other"))).toBeNull();
    expect(boxOpen(randomBytes(a.secret.length), box, utf8("ctx"))).toBeNull();
  });

  test("a tampered or truncated box does not open", () => {
    const box = boxSeal(a.pub, utf8("key"), utf8("ctx"));
    for (const at of [0, 6, 100, 1700, box.length - 1]) {
      const bad = Uint8Array.from(box);
      bad[at] = (bad[at] as number) ^ 1;
      expect(boxOpen(a.secret, bad, utf8("ctx"))).toBeNull();
    }
    expect(boxOpen(a.secret, box.subarray(0, box.length - 1), utf8("ctx"))).toBeNull();
    expect(boxOpen(a.secret, new Uint8Array(0), utf8("ctx"))).toBeNull();
  });

  test("boxing to something that is not a pqbox-max key throws", () => {
    expect(() => boxSeal(randomBytes(32), utf8("key"), utf8("ctx"))).toThrow();
  });
});

/** Each derivation at pqbox's default costs (64 MiB, 3 passes) takes up to a second or so. */
const ARGON_TEST_TIMEOUT = 60_000;

describe("vault (pqbox Argon2id + AEAD)", () => {
  const small = { mCost: 1024, tCost: 2, pCost: 1 };

  test("new locks use pqbox's default Argon2id costs", () => {
    expect({ ...ARGON }).toEqual({ mCost: 65536, tCost: 3, pCost: 1 });
  });

  test("pqbox's Argon2id is deterministic, salted, and plain Argon2id", () => {
    const salt = newSalt();
    expect(salt.length).toBe(16);
    const key = argon2Key(utf8("correct horse"), salt, small);
    expect(key.length).toBe(32);
    expect(argon2Key(utf8("correct horse"), salt, small)).toEqual(key);
    expect(toHex(argon2Key(utf8("correct horse"), newSalt(), small))).not.toBe(toHex(key));
    expect(toHex(argon2Key(utf8("correct horsf"), salt, small))).not.toBe(toHex(key));
    expect(toHex(argon2Key(utf8("correct horse"), salt, { ...small, tCost: 3 }))).not.toBe(
      toHex(key),
    );
    // The same key as another Argon2id implementation given the same inputs.
    const other = argon2id(utf8("correct horse"), salt, { t: 2, m: 1024, p: 1, dkLen: 32 });
    expect(toHex(key)).toBe(toHex(other));
    expect(() => argon2Key(utf8("x"), new Uint8Array(8), small)).toThrow();
  });

  test(
    "a key derived once seals every save, and the passphrase opens them",
    async () => {
      const vk = await newVaultKey("correct horse");
      for (const text of ["first", "second"]) {
        const blob = sealVault(vk, utf8(text));
        expect(blob[0]).toBe(VAULT_VERSION);
        const { data, vk: again } = await openVault("correct horse", blob);
        expect(new TextDecoder().decode(data)).toBe(text);
        expect(again.key).toEqual(vk.key);
      }
      await expect(openVault("wrong", sealVault(vk, utf8("x")))).rejects.toThrow();
    },
    ARGON_TEST_TIMEOUT,
  );

  test(
    "version 0x02 derives with pqbox's default costs, whatever the blob says",
    async () => {
      const vk = await newVaultKey("correct horse");
      expect(vk.key).toEqual(argon2Key(utf8("correct horse"), vk.salt, ARGON));
    },
    ARGON_TEST_TIMEOUT,
  );

  test(
    "locks and unlocks; a wrong passphrase fails",
    async () => {
      const blob = await lock("correct horse", utf8("secret"));
      expect(new TextDecoder().decode(await unlock("correct horse", blob))).toBe("secret");
      await expect(unlock("wrong", blob)).rejects.toThrow();
    },
    ARGON_TEST_TIMEOUT,
  );

  test(
    "tampered data or salt, an unknown version or a truncated lock fail",
    async () => {
      const vk = await newVaultKey("pw");
      const blob = sealVault(vk, utf8("secret"));
      // salt, pqbox header, nonce, body, tag
      for (const at of [1, 17, 30, 50, blob.length - 1]) {
        const bad = Uint8Array.from(blob);
        bad[at] = (bad[at] as number) ^ 1;
        await expect(openVault("pw", bad)).rejects.toThrow();
      }
      for (const v of [0, 1, 3, 255]) {
        const other = Uint8Array.from(blob);
        other[0] = v;
        await expect(openVault("pw", other)).rejects.toThrow("not a lock");
      }
      await expect(openVault("pw", blob.subarray(0, 40))).rejects.toThrow();
    },
    ARGON_TEST_TIMEOUT,
  );
});
