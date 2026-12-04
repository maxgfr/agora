import { describe, expect, test } from "bun:test";
import { newVaultKey, sealVault } from "../crypto/vault";
import { concat, randomBytes, utf8 } from "../lib/bytes";
import { isEmptyNewerProfile, isNewerProfile } from "./newer";

/** pqbox's AEAD header, then a nonce, a ciphertext and a tag. */
const pqboxAead = () => concat(Uint8Array.of(0x50, 0x51, 0x42, 0x02, 0x31, 0x01), randomBytes(60));

describe("profiles of a newer version", () => {
  test("a plain version 2 profile with groups is newer", () => {
    const blob = utf8(JSON.stringify({ v: 2, groups: [{ id: "g" }] }));
    expect(isNewerProfile(blob)).toBe(true);
    expect(isEmptyNewerProfile(blob)).toBe(false);
  });

  test("a plain version 2 profile without groups may be replaced", () => {
    const blob = utf8(JSON.stringify({ v: 2, groups: [] }));
    expect(isNewerProfile(blob)).toBe(false);
    expect(isEmptyNewerProfile(blob)).toBe(true);
  });

  test("pqbox locks, with and without a version byte, are newer", () => {
    expect(isNewerProfile(concat(randomBytes(16), pqboxAead()))).toBe(true);
    expect(isNewerProfile(concat(Uint8Array.of(2), randomBytes(16), pqboxAead()))).toBe(true);
  });

  test("this version's profiles are not", async () => {
    const plain = utf8(JSON.stringify({ v: 1, groups: [{ id: "g" }] }));
    expect(isNewerProfile(plain)).toBe(false);
    expect(isEmptyNewerProfile(plain)).toBe(false);
    const locked = sealVault(await newVaultKey("pass"), plain);
    expect(isNewerProfile(locked)).toBe(false);
    expect(isEmptyNewerProfile(locked)).toBe(false);
  });
});
