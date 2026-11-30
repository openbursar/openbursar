// A software WebAuthn authenticator (ES256, attestation "none") for tests: no browser needed. Same approach as the
// spike's passkey-flow script; the real-device test (a phone) passed against the same server code.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

// Minimal CBOR encoder: uint, negint, text, bytes, map.
function cbor(v: unknown): Buffer {
  const head = (maj: number, n: number) =>
    n < 24 ? Buffer.from([(maj << 5) | n]) : n < 256 ? Buffer.from([(maj << 5) | 24, n]) : Buffer.from([(maj << 5) | 25, n >> 8, n & 255]);
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (Buffer.isBuffer(v)) { const b = v as Buffer; return Buffer.concat([head(2, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("cbor: unsupported value");
}

type Key = { privateKey: KeyObject; counter: number; userHandle: Buffer };

export class VirtualAuthenticator {
  keys = new Map<string, Key>();
  constructor(private origin: string, private rpId: string) {}

  /** navigator.credentials.create(): returns a RegistrationResponseJSON. */
  create(opts: any, o = this.origin, rp = this.rpId) {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const credId = randomBytes(32);
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, unb64u(jwk.x)], [-3, unb64u(jwk.y)]]));
    const idLen = Buffer.alloc(2); idLen.writeUInt16BE(credId.length);
    const authData = Buffer.concat([sha(rp), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), idLen, credId, cose]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: opts.challenge, origin: o, crossOrigin: false }));
    this.keys.set(b64u(credId), { privateKey, counter: 0, userHandle: unb64u(opts.user.id) });
    return {
      id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {},
      response: {
        attestationObject: b64u(cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))),
        clientDataJSON: b64u(clientData), transports: ["internal"],
      },
    };
  }

  /** navigator.credentials.get(): returns an AuthenticationResponseJSON. */
  get(opts: any, o = this.origin, rp = this.rpId, credId = [...this.keys.keys()][0]) {
    const k = this.keys.get(credId)!;
    k.counter++;
    const ctr = Buffer.alloc(4); ctr.writeUInt32BE(k.counter);
    const authData = Buffer.concat([sha(rp), Buffer.from([0x05]), ctr]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: opts.challenge, origin: o, crossOrigin: false }));
    const signature = sign("sha256", Buffer.concat([authData, sha(clientData)]), k.privateKey);
    return {
      id: credId, rawId: credId, type: "public-key", clientExtensionResults: {},
      response: { authenticatorData: b64u(authData), clientDataJSON: b64u(clientData), signature: b64u(signature), userHandle: b64u(k.userHandle) },
    };
  }
  setCounter(credId: string, n: number) { this.keys.get(credId)!.counter = n; }
  ids() { return [...this.keys.keys()]; }
}
