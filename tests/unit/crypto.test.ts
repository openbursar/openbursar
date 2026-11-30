import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { deriveKey, decrypt, encrypt, masterSecret, randomToken, safeEqual, sha256hex } from "../../lib/crypto";

const KEYS = ["TOKEN_ENC_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"] as const;
const saved: Record<string, string | undefined> = {};
const setKeys = (v: Partial<Record<(typeof KEYS)[number], string>>) => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, v);
};
beforeEach(() => { for (const k of KEYS) saved[k] = process.env[k]; setKeys({ TOKEN_ENC_KEY: "unit-test-master-secret" }); });
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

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
    setKeys({ TOKEN_ENC_KEY: "another-master-secret" });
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

describe("key derivation", () => {
  test("is deterministic, 32 bytes, and separated by purpose", () => {
    const a = deriveKey("encryption");
    assert.equal(a.length, 32);
    assert.deepEqual(a, deriveKey("encryption"));
    assert.notDeepEqual(a, deriveKey("agent_reader"));
  });
  test("is stable across processes (pinned vector, and a child process agrees)", () => {
    setKeys({ TOKEN_ENC_KEY: "0".repeat(64) });
    const here = deriveKey("agent_reader").toString("hex");
    // Pinned: changing this value would lock every existing deployment out of its encrypted data and
    // change the agent_reader password that scripts/migrate.mjs sets.
    assert.equal(here, "e19efd3d67a9b76737ab391eb1c510610f360031620e598ffc07b393d542ddef");
    assert.equal(deriveKey("encryption").toString("hex"), "73092150afa64e2ccfec6e6defad6a1c8a02bc515a9e254415a342180f4902bb");
    const out = execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", `import { deriveKey } from "./lib/crypto.ts"; process.stdout.write(deriveKey("agent_reader").toString("hex"))`],
      { env: { ...process.env, TOKEN_ENC_KEY: "0".repeat(64) }, encoding: "utf8" },
    );
    assert.equal(out, here);
  });
  test("ciphertext written by one process decrypts in another", () => {
    setKeys({ TOKEN_ENC_KEY: "cross-process" });
    const enc = encrypt("hello from parent");
    const out = execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", `import { decrypt } from "./lib/crypto.ts"; process.stdout.write(decrypt(process.argv[1]))`, enc],
      { env: { ...process.env, TOKEN_ENC_KEY: "cross-process" }, encoding: "utf8" },
    );
    assert.equal(out, "hello from parent");
  });
  test("the migration runner and lib/crypto derive the same agent_reader password", async () => {
    // scripts/migrate.mjs duplicates the derivation (it cannot import TS); keep them in lockstep.
    const { hkdfSync } = await import("node:crypto");
    setKeys({ TOKEN_ENC_KEY: "lockstep" });
    const viaMigrate = Buffer.from(hkdfSync("sha256", Buffer.from("lockstep", "utf8"), "openbursar", "agent_reader", 32)).toString("hex");
    assert.equal(deriveKey("agent_reader").toString("hex"), viaMigrate);
  });
});

describe("master secret precedence", () => {
  test("TOKEN_ENC_KEY > SUPABASE_SECRET_KEY > SUPABASE_SERVICE_ROLE_KEY", () => {
    setKeys({ TOKEN_ENC_KEY: "a", SUPABASE_SECRET_KEY: "b", SUPABASE_SERVICE_ROLE_KEY: "c" });
    assert.equal(masterSecret().source, "TOKEN_ENC_KEY");
    setKeys({ SUPABASE_SECRET_KEY: "b", SUPABASE_SERVICE_ROLE_KEY: "c" });
    assert.equal(masterSecret().source, "SUPABASE_SECRET_KEY");
    setKeys({ SUPABASE_SERVICE_ROLE_KEY: "c" });
    assert.equal(masterSecret().source, "SUPABASE_SERVICE_ROLE_KEY");
  });
  test("with none set, a helpful error", () => {
    setKeys({});
    assert.throws(() => encrypt("x"), /No master secret/);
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
