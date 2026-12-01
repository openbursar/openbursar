// Passkey ceremonies (WebAuthn) and the owner claim, as plain Request -> Response handlers for the Worker entry.
//   POST /auth/register/options   first run: {setupCode}; afterwards: needs a session ("add another passkey")
//   POST /auth/register/verify    {response, label}
//   POST /auth/login/options
//   POST /auth/login/verify       {response}
//   POST /auth/reauth/options     signed-in owner: assertion options, user verification required
//   POST /auth/reauth/verify      {response}: sets the fresh-auth marker cookie (lib/auth/reauth.ts)
//   POST /auth/logout
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import {
  AuthConfigError, CHALLENGE_COOKIE, CHALLENGE_TTL, MIN_PASSPHRASE, SESSION_COOKIE, b64u, clearCookie, insecureLocal, readCookie, safeEqual, setCookie, sign, unb64u, unsign,
} from "./core";
import { reauthCookie } from "./reauth";
import { sessionCookie, sessionFromRequest } from "./session";
import {
  clearSetupAttempts, getPasskey, listPasskeys, ownerId, reserveSetupAttempt, savePasskey, touchPasskey,
} from "./store";
import { captureTimezoneIfUnset } from "../settings";
import type { AuthEnv } from "./types";

const enc = new TextEncoder();

export const rpFor = (req: Request) => {
  const u = new URL(req.url);
  return { rpID: u.hostname, origin: u.origin };
};

function json(data: unknown, status = 200, cookies: string[] = []): Response {
  const h = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(JSON.stringify(data), { status, headers: h });
}
const err = (error: string, status: number) => json({ error }, status);

const exp = (ttl: number) => Math.floor(Date.now() / 1000) + ttl;

/** Routes under /auth/ that this module serves. Returns null for anything else. */
export async function handlePasskeyRoute(req: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/auth/")) return null;
  if (req.method !== "POST") return new Response("Not found", { status: 404 });
  // CSRF: every auth POST must come from our own origin (SameSite=Lax cookies are the second layer).
  if (req.headers.get("origin") !== url.origin) return err("bad origin", 403);

  try {
    switch (url.pathname) {
      case "/auth/register/options": return await registerOptions(req, env);
      case "/auth/register/verify": return await registerVerify(req, env);
      case "/auth/login/options": return await loginOptions(req, env);
      case "/auth/login/verify": return await loginVerify(req, env);
      case "/auth/reauth/options": return await reauthOptions(req, env);
      case "/auth/reauth/verify": return await reauthVerify(req, env);
      case "/auth/logout": return logout(req);
    }
  } catch (e) {
    if (e instanceof AuthConfigError) return err(e.message, 500);
    throw e;
  }
  return new Response("Not found", { status: 404 });
}

async function body(req: Request): Promise<Record<string, any>> {
  return ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
}

async function registerOptions(req: Request, env: AuthEnv): Promise<Response> {
  const b = await body(req);
  const { rpID } = rpFor(req);
  const owner = await ownerId(env.DB);
  let userId: string;
  let claim = false;
  if (!owner) {
    // First run: the setup code (OWNER_PASSPHRASE itself) proves the person deploying this is the one claiming it.
    const secret = env.OWNER_PASSPHRASE;
    if (!secret || secret.length < MIN_PASSPHRASE) throw new AuthConfigError(`OWNER_PASSPHRASE is missing or shorter than ${MIN_PASSPHRASE} characters. Set it as a Worker secret, then reload.`);
    if (!(await reserveSetupAttempt(env.DB))) return err("Too many wrong codes. Try again in 15 minutes.", 429);
    if (!(await safeEqual(String(b.setupCode ?? ""), secret))) return err("That setup code is not right.", 403);
    await clearSetupAttempts(env.DB);
    userId = crypto.randomUUID().replaceAll("-", "");
    claim = true;
  } else {
    if (!(await sessionFromRequest(req, env))) return err("Sign in first.", 401);
    userId = owner;
  }
  const existing = await listPasskeys(env.DB);
  const opts = await generateRegistrationOptions({
    rpName: "OpenBursar", rpID, userName: "owner", userID: enc.encode(userId), attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
  const chal = await sign(env, "challenge", { t: "reg", c: opts.challenge, u: userId, s: claim, exp: exp(CHALLENGE_TTL) });
  return json(opts, 200, [setCookie(CHALLENGE_COOKIE, chal, CHALLENGE_TTL, insecureLocal(req))]);
}

async function registerVerify(req: Request, env: AuthEnv): Promise<Response> {
  const b = await body(req);
  const { rpID, origin } = rpFor(req);
  const ch = await unsign<{ t: string; c: string; u: string; s: boolean; exp: number }>(env, "challenge", readCookie(req.headers.get("cookie"), CHALLENGE_COOKIE, insecureLocal(req)));
  if (!ch || ch.t !== "reg") return err("That request expired. Start again.", 400);
  if (!ch.s) {
    const s = await sessionFromRequest(req, env);
    if (!s || s.owner !== ch.u) return err("Sign in first.", 401);
  }
  let v;
  try {
    v = await verifyRegistrationResponse({ response: b.response as RegistrationResponseJSON, expectedChallenge: ch.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false });
  } catch (e) {
    return err(String((e as Error).message ?? e), 400);
  }
  if (!v.verified || !v.registrationInfo) return err("Could not verify the passkey.", 400);
  const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
  const label = String(b.label ?? "").trim() || (ch.s ? "First passkey" : "Passkey");
  const stored = await savePasskey(env.DB, ch.u, {
    credentialId: credential.id, publicKey: b64u(credential.publicKey), counter: credential.counter,
    transports: credential.transports ?? [], deviceType: credentialDeviceType, backedUp: credentialBackedUp, label,
  }, ch.s);
  if (!stored) return err("Someone else claimed this instance first.", 409);
  await captureTimezoneIfUnset(b.timezone, env.DB);
  const cookies = [clearCookie(CHALLENGE_COOKIE, insecureLocal(req))];
  if (ch.s) cookies.unshift(await sessionCookie(env, ch.u, undefined, insecureLocal(req)));
  return json({ ok: true, claimed: ch.s }, 200, cookies);
}

async function loginOptions(req: Request, env: AuthEnv): Promise<Response> {
  if (!(await ownerId(env.DB))) return err("This instance has no owner yet.", 409);
  const { rpID } = rpFor(req);
  const opts = await generateAuthenticationOptions({ rpID, userVerification: "preferred" });
  const chal = await sign(env, "challenge", { t: "auth", c: opts.challenge, exp: exp(CHALLENGE_TTL) });
  return json(opts, 200, [setCookie(CHALLENGE_COOKIE, chal, CHALLENGE_TTL, insecureLocal(req))]);
}

async function loginVerify(req: Request, env: AuthEnv): Promise<Response> {
  const b = await body(req);
  const { rpID, origin } = rpFor(req);
  const ch = await unsign<{ t: string; c: string; exp: number }>(env, "challenge", readCookie(req.headers.get("cookie"), CHALLENGE_COOKIE, insecureLocal(req)));
  if (!ch || ch.t !== "auth") return err("That request expired. Try again.", 400);
  const resp = b.response as AuthenticationResponseJSON | undefined;
  const cred = resp?.id ? await getPasskey(env.DB, String(resp.id)) : null;
  if (!cred) return err("This passkey is not registered here.", 401);
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response: resp!, expectedChallenge: ch.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
      credential: { id: cred.credential_id, publicKey: unb64u(cred.public_key), counter: cred.counter, transports: cred.transports ? JSON.parse(cred.transports) : undefined },
    });
  } catch (e) {
    return err(String((e as Error).message ?? e), 401);
  }
  if (!v.verified) return err("Could not verify the passkey.", 401);
  await touchPasskey(env.DB, cred.credential_id, v.authenticationInfo.newCounter);
  await captureTimezoneIfUnset(b.timezone, env.DB);
  return json({ ok: true }, 200, [await sessionCookie(env, cred.user_id, undefined, insecureLocal(req)), clearCookie(CHALLENGE_COOKIE, insecureLocal(req))]);
}

async function reauthOptions(req: Request, env: AuthEnv): Promise<Response> {
  const sess = await sessionFromRequest(req, env);
  if (!sess) return err("Sign in first.", 401);
  const { rpID } = rpFor(req);
  const opts = await generateAuthenticationOptions({
    rpID, userVerification: "required",
    allowCredentials: (await listPasskeys(env.DB)).map((c) => ({ id: c.credential_id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
  });
  const chal = await sign(env, "challenge", { t: "reauth", c: opts.challenge, u: sess.owner, exp: exp(CHALLENGE_TTL) });
  return json(opts, 200, [setCookie(CHALLENGE_COOKIE, chal, CHALLENGE_TTL, insecureLocal(req))]);
}

async function reauthVerify(req: Request, env: AuthEnv): Promise<Response> {
  const sess = await sessionFromRequest(req, env);
  if (!sess) return err("Sign in first.", 401);
  const b = await body(req);
  const { rpID, origin } = rpFor(req);
  const ch = await unsign<{ t: string; c: string; u: string; exp: number }>(env, "challenge", readCookie(req.headers.get("cookie"), CHALLENGE_COOKIE, insecureLocal(req)));
  if (!ch || ch.t !== "reauth" || ch.u !== sess.owner) return err("That request expired. Try again.", 400);
  const resp = b.response as AuthenticationResponseJSON | undefined;
  const cred = resp?.id ? await getPasskey(env.DB, String(resp.id)) : null;
  if (!cred || cred.user_id !== sess.owner) return err("This passkey is not registered here.", 401);
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response: resp!, expectedChallenge: ch.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: cred.credential_id, publicKey: unb64u(cred.public_key), counter: cred.counter, transports: cred.transports ? JSON.parse(cred.transports) : undefined },
    });
  } catch (e) {
    return err(String((e as Error).message ?? e), 401);
  }
  if (!v.verified) return err("Could not verify the passkey.", 401);
  await touchPasskey(env.DB, cred.credential_id, v.authenticationInfo.newCounter);
  return json({ ok: true }, 200, [await reauthCookie(env, sess.owner, undefined, insecureLocal(req)), clearCookie(CHALLENGE_COOKIE, insecureLocal(req))]);
}

function logout(req: Request): Response {
  const cookies = [clearCookie(SESSION_COOKIE, insecureLocal(req))];
  // A plain HTML form post (no JS) gets a redirect; fetch() callers get JSON.
  if ((req.headers.get("content-type") ?? "").includes("form")) {
    const h = new Headers({ location: "/login", "cache-control": "no-store" });
    for (const c of cookies) h.append("set-cookie", c);
    return new Response(null, { status: 303, headers: h });
  }
  return json({ ok: true }, 200, cookies);
}
