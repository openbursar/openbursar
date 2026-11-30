import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { deriveKey, decrypt, encrypt, masterSecret, randomToken, safeEqual, setupCodeMatches, sha256hex } from "../../lib/crypto";

const PINNED = {
  encryption: "73092150afa64e2ccfec6e6defad6a1c8a02bc515a9e254415a342180f4902bb",
  setup: "ce7d50a64280d0b0c2812ec3ee11ef3036c4c5ee7f909addb20cd805578ab3b0",
  session: "68bc47f62c534f7211b2cc4834f72a2ef604bdf946b07205d822fda630e5046a",
};
const saved = process.env.OWNER_PASSPHRASE;
const setKeys = (v: { OWNER_PASSPHRASE?: string }) => {
  delete process.env.OWNER_PASSPHRASE;
  Object.assign(process.env, v);
};
beforeEach(() => { setKeys({ OWNER_PASSPHRASE: "unit-test-master-secret" }); });
afterEach(() => { if (saved === undefined) delete process.env.OWNER_PASSPHRASE; else process.env.OWNER_PASSPHRASE = saved; });

describe("encrypt / decrypt", () => {
  test("round trips, including empty and non-ASCII strings", () => {
    for (const s of ["", "access-sandbox-123", "ünïcödé ✓ 日本語 💸", JSON.stringify({ clientId: "a", secret: "b" }), "x".repeat(100_000)]) {
      assert.equal(decrypt(encrypt(s)), s);
    }
  });
  test("is randomized (fresh IV every time) and never contains the plaintext", () => {
    const a = encrypt("same"), b = encrypt("same");
    assert.notEqual(a, b);
    assert.ok(!Buffer.from(a, "base64").toString("latin1").includes("same"));
  });
  test("layout is base64(iv12 | tag16 | ciphertext)", () => {
    assert.equal(Buffer.from(encrypt("abc"), "base64").length, 12 + 16 + 3);
  });
  test("a different master secret cannot decrypt", () => {
    const enc = encrypt("secret");
    setKeys({ OWNER_PASSPHRASE: "another-master-secret" });
    assert.throws(() => decrypt(enc));
  });
  test("tampering with any part is detected", () => {
    const raw = Buffer.from(encrypt("secret value"), "base64");
    for (const i of [0, 12, 28, raw.length - 1]) {
      const bad = Buffer.from(raw);
      bad[i] ^= 1;
      assert.throws(() => decrypt(bad.toString("base64")), `byte ${i}`);
    }
    assert.throws(() => decrypt(raw.subarray(0, 20).toString("base64")));
    assert.throws(() => decrypt(""));
  });
});

describe("key derivation (one secret, HKDF with distinct info strings)", () => {
  test("is deterministic, 32 bytes, and separated by purpose", () => {
    const a = deriveKey("encryption");
    assert.equal(a.length, 32);
    assert.deepEqual(a, deriveKey("encryption"));
    const all = (["encryption", "setup-code", "session", "cron"] as const).map((p) => deriveKey(p).toString("hex"));
    assert.equal(new Set(all).size, 4, "every purpose derives a different key");
  });
  test("is stable across processes (pinned vectors, and a child process agrees)", () => {
    setKeys({ OWNER_PASSPHRASE: "0".repeat(64) });
    // Pinned: changing these would lock every existing deployment out of its encrypted data and sessions.
    assert.equal(deriveKey("encryption").toString("hex"), PINNED.encryption);
    assert.equal(deriveKey("setup-code").toString("hex"), PINNED.setup);
    assert.equal(deriveKey("session").toString("hex"), PINNED.session);
    const out = execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", `import { deriveKey } from "./lib/crypto.ts"; process.stdout.write(deriveKey("encryption").toString("hex"))`],
      { env: { ...process.env, OWNER_PASSPHRASE: "0".repeat(64) }, encoding: "utf8" },
    );
    assert.equal(out, PINNED.encryption);
  });
  test("ciphertext written by one process decrypts in another", () => {
    setKeys({ OWNER_PASSPHRASE: "cross-process-passphrase" });
    const enc = encrypt("hello from parent");
    const out = execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", `import { decrypt } from "./lib/crypto.ts"; process.stdout.write(decrypt(process.argv[1]))`, enc],
      { env: { ...process.env, OWNER_PASSPHRASE: "cross-process-passphrase" }, encoding: "utf8" },
    );
    assert.equal(out, "hello from parent");
  });
});

describe("OWNER_PASSPHRASE", () => {
  test("the setup code is the passphrase: matches only itself, in constant-time form", () => {
    setKeys({ OWNER_PASSPHRASE: "my long owner passphrase" });
    assert.equal(setupCodeMatches("my long owner passphrase"), true);
    assert.equal(setupCodeMatches("my long owner passphrasE"), false);
    assert.equal(setupCodeMatches(""), false);
    assert.equal(setupCodeMatches("x".repeat(10_000)), false);
  });
  test("the setup-code key is not the encryption key (typing it never reveals the data key)", () => {
    assert.notDeepEqual(deriveKey("setup-code"), deriveKey("encryption"));
  });
  test("with none set, or too short, a helpful error", () => {
    setKeys({});
    assert.throws(() => encrypt("x"), /No master secret/);
    setKeys({ OWNER_PASSPHRASE: "short" });
    assert.throws(() => masterSecret(), /too short/);
  });
});

describe("helpers", () => {
  test("sha256hex", () => {
    assert.equal(sha256hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  test("safeEqual", () => {
    assert.equal(safeEqual("token", "token"), true);
    assert.equal(safeEqual("token", "tokeN"), false);
    assert.equal(safeEqual("token", "token "), false);
    assert.equal(safeEqual("", "x"), false);
    assert.equal(safeEqual("a", "a".repeat(1000)), false); // different lengths do not throw
  });
  test("randomToken is url-safe and unique", () => {
    const a = randomToken(), b = randomToken();
    assert.notEqual(a, b);
    assert.match(a, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(randomToken(8).length, 11);
  });
});
