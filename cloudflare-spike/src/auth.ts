// Owner login: passkeys (WebAuthn) built into the Worker. No external IdP, no extra Cloudflare product.
//  - first run: /login shows a "claim" form that needs the one-time SETUP_CODE (a Worker secret chosen at deploy)
//  - passkeys live in D1 (fin_passkeys); the owner is the single row in fin_members
//  - session = HttpOnly signed cookie (HMAC-SHA256, 7 days) bound to the current owner id
//  - recovery: set/rotate the RESET_OWNER Worker secret -> owner + passkeys wiped, /login offers the claim form again
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

export type AuthEnv = { DB: D1Database; SETUP_CODE?: string; TOKEN_ENC_KEY?: string; RESET_OWNER?: string };

const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

async function hmacKey(env: AuthEnv, label: string) {
  const master = env.TOKEN_ENC_KEY;
  if (!master) throw new Error("TOKEN_ENC_KEY is not set");
  const base = await crypto.subtle.importKey("raw", enc.encode(master), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("openbursar"), info: enc.encode(label) }, base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]);
}
async function sign(env: AuthEnv, label: string, payload: object): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env, label), enc.encode(body));
  return `${body}.${b64u(sig)}`;
}
async function unsign<T>(env: AuthEnv, label: string, token: string | undefined): Promise<T | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(env, label), unb64u(sig), enc.encode(body));
  if (!ok) return null;
  const p = JSON.parse(new TextDecoder().decode(unb64u(body))) as T & { exp: number };
  return p.exp * 1000 > Date.now() ? p : null;
}
async function safeEqual(a: string, b: string) {
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < xa.length; i++) d |= xa[i] ^ ya[i];
  return d === 0;
}
const cookies = (req: Request) => Object.fromEntries((req.headers.get("cookie") ?? "").split(/;\s*/).filter(Boolean).map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]));
const setCookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const json = (data: unknown, status = 200, headers: Record<string, string | string[]> = {}) => {
  const h = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const [k, v] of Object.entries(headers)) for (const x of Array.isArray(v) ? v : [v]) h.append(k, x);
  return new Response(JSON.stringify(data), { status, headers: h });
};

const SESSION = "__Host-ob_session", CHAL = "__Host-ob_chal";
const SESSION_TTL = 7 * 86400;

// ---- owner state ----
export async function ownerId(env: AuthEnv): Promise<string | null> {
  const r = await env.DB.prepare("select user_id from fin_members limit 1").first<{ user_id: string }>();
  return r?.user_id ?? null;
}

let resetChecked = "";
/** "If you can redeploy, you're the owner": a new RESET_OWNER secret value wipes the owner and passkeys (once per value). */
export async function maybeReset(env: AuthEnv) {
  if (!env.RESET_OWNER) return;
  const h = await sha256(env.RESET_OWNER);
  if (resetChecked === h) return;
  const row = await env.DB.prepare("select value from fin_settings where key = 'reset_applied'").first<{ value: string }>();
  if (row?.value !== JSON.stringify(h)) {
    await env.DB.batch([
      env.DB.prepare("delete from fin_passkeys"),
      env.DB.prepare("delete from fin_members"),
      env.DB.prepare("insert into fin_settings (key, value) values ('reset_applied', ?1) on conflict (key) do update set value = excluded.value").bind(JSON.stringify(h)),
    ]);
  }
  resetChecked = h;
}

export async function session(req: Request, env: AuthEnv): Promise<{ owner: string } | null> {
  const p = await unsign<{ sub: string; exp: number }>(env, "session", cookies(req)[SESSION]);
  if (!p) return null;
  const owner = await ownerId(env); // a reset or a new owner invalidates all old sessions
  return owner && owner === p.sub ? { owner } : null;
}
const sessionCookie = async (env: AuthEnv, owner: string) => setCookie(SESSION, await sign(env, "session", { sub: owner, exp: Math.floor(Date.now() / 1000) + SESSION_TTL }), SESSION_TTL);

const rpFor = (req: Request) => { const u = new URL(req.url); return { rpID: u.hostname, origin: u.origin }; };

// ---- setup-code brute-force limiter (D1) ----
async function setupAllowed(env: AuthEnv): Promise<boolean> {
  const r = await env.DB.prepare("select value from fin_settings where key = 'setup_fail'").first<{ value: string }>();
  const v = r ? (JSON.parse(r.value) as { n: number; since: number }) : { n: 0, since: Date.now() };
  return !(v.n >= 5 && Date.now() - v.since < 15 * 60_000);
}
async function setupFailed(env: AuthEnv) {
  const r = await env.DB.prepare("select value from fin_settings where key = 'setup_fail'").first<{ value: string }>();
  let v = r ? (JSON.parse(r.value) as { n: number; since: number }) : { n: 0, since: Date.now() };
  if (Date.now() - v.since > 15 * 60_000) v = { n: 0, since: Date.now() };
  v.n++;
  await env.DB.prepare("insert into fin_settings (key, value) values ('setup_fail', ?1) on conflict (key) do update set value = excluded.value").bind(JSON.stringify(v)).run();
}

const page = (body: string) => new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>OpenBursar sign in</title>
<body style="font:16px system-ui;max-width:28rem;margin:3rem auto;padding:0 1rem">${body}`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });

const CLIENT_JS = `
const b64u=(b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
const unb64u=(s)=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const post=async(u,b)=>{const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||r.status);return j;};
const msg=(t)=>{document.getElementById('msg').textContent=t};
async function register(setupCode,label){
  const o=await post('/auth/register/options',{setupCode});
  o.challenge=unb64u(o.challenge);o.user.id=unb64u(o.user.id);(o.excludeCredentials||[]).forEach(c=>c.id=unb64u(c.id));
  const c=await navigator.credentials.create({publicKey:o});
  return post('/auth/register/verify',{label,response:{id:c.id,rawId:b64u(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),response:{attestationObject:b64u(c.response.attestationObject),clientDataJSON:b64u(c.response.clientDataJSON),transports:c.response.getTransports?c.response.getTransports():[]}}});
}
async function login(){
  const o=await post('/auth/login/options');o.challenge=unb64u(o.challenge);
  const c=await navigator.credentials.get({publicKey:o});
  return post('/auth/login/verify',{response:{id:c.id,rawId:b64u(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),response:{authenticatorData:b64u(c.response.authenticatorData),clientDataJSON:b64u(c.response.clientDataJSON),signature:b64u(c.response.signature),userHandle:c.response.userHandle?b64u(c.response.userHandle):undefined}}});
}
const next=new URLSearchParams(location.search).get('next');const dest=(next&&next.startsWith('/')&&!next.startsWith('//'))?next:'/';
`;

export async function loginPage(req: Request, env: AuthEnv): Promise<Response> {
  const owner = await ownerId(env);
  if (owner) {
    return page(`<h1>OpenBursar</h1><p><button id=go>Sign in with a passkey</button></p><p id=msg></p>
<script>${CLIENT_JS}
document.getElementById('go').onclick=async()=>{try{await login();location.href=dest}catch(e){msg(e.message)}};</script>`);
  }
  return page(`<h1>Claim this OpenBursar</h1><p>No owner yet. Enter the setup code you chose when you deployed, then create a passkey.</p>
<p><input id=code type=password placeholder="Setup code" autocomplete=off></p><p><button id=go>Create passkey</button></p><p id=msg></p>
<script>${CLIENT_JS}
document.getElementById('go').onclick=async()=>{try{await register(document.getElementById('code').value,'first passkey');location.href=dest}catch(e){msg(e.message)}};</script>`);
}

export async function passkeysPage(req: Request, env: AuthEnv): Promise<Response> {
  const s = await session(req, env);
  if (!s) return Response.redirect(new URL("/login?next=/auth/passkeys", req.url).toString(), 302);
  const rows = (await env.DB.prepare("select label, created_at from fin_passkeys order by created_at").all<{ label: string; created_at: string }>()).results;
  const esc = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return page(`<h1>Passkeys</h1><ul>${rows.map((r) => `<li>${esc(r.label ?? "passkey")} (${esc(r.created_at)})</li>`).join("")}</ul>
<p><input id=label placeholder="Name, e.g. Phone"> <button id=go>Add a passkey</button></p><p id=msg></p>
<script>${CLIENT_JS}
document.getElementById('go').onclick=async()=>{try{await register(undefined,document.getElementById('label').value||'passkey');location.reload()}catch(e){msg(e.message)}};</script>`);
}

/** Routes under /auth/*. Returns null when the path is not an auth route. */
export async function handleAuth(req: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/auth/") && url.pathname !== "/login") return null;
  if (url.pathname === "/login" && req.method === "GET") return loginPage(req, env);
  if (url.pathname === "/auth/passkeys" && req.method === "GET") return passkeysPage(req, env);
  if (req.method !== "POST") return new Response("not found", { status: 404 });
  // CSRF: these are JSON POSTs; also require same-origin.
  if (req.headers.get("origin") !== url.origin) return json({ error: "bad origin" }, 403);
  const { rpID, origin } = rpFor(req);
  const body = (await req.json().catch(() => ({}))) as Record<string, any>;
  const jar = cookies(req);

  switch (url.pathname) {
    case "/auth/register/options": {
      const owner = await ownerId(env);
      let uid: string;
      let setup = false;
      if (!owner) {
        if (!env.SETUP_CODE || env.SETUP_CODE.length < 8) return json({ error: "SETUP_CODE secret is missing or shorter than 8 characters" }, 500);
        if (!(await setupAllowed(env))) return json({ error: "too many attempts, try again in 15 minutes" }, 429);
        if (!(await safeEqual(String(body.setupCode ?? ""), env.SETUP_CODE))) { await setupFailed(env); return json({ error: "wrong setup code" }, 403); }
        uid = crypto.randomUUID().replaceAll("-", "");
        setup = true;
      } else {
        if (!(await session(req, env))) return json({ error: "sign in first" }, 401);
        uid = owner;
      }
      const existing = (await env.DB.prepare("select credential_id, transports from fin_passkeys").all<{ credential_id: string; transports: string | null }>()).results;
      const opts = await generateRegistrationOptions({
        rpName: "OpenBursar", rpID, userName: "owner", userID: enc.encode(uid), attestationType: "none",
        excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
        authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
      });
      const chal = await sign(env, "chal", { c: opts.challenge, u: uid, s: setup, exp: Math.floor(Date.now() / 1000) + 300 });
      return json(opts, 200, { "set-cookie": setCookie(CHAL, chal, 300) });
    }
    case "/auth/register/verify": {
      const ch = await unsign<{ c: string; u: string; s: boolean }>(env, "chal", jar[CHAL]);
      if (!ch) return json({ error: "challenge expired" }, 400);
      if (!ch.s && !(await session(req, env))) return json({ error: "sign in first" }, 401);
      let v;
      try {
        v = await verifyRegistrationResponse({ response: body.response as RegistrationResponseJSON, expectedChallenge: ch.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false });
      } catch (e) { return json({ error: String((e as Error).message) }, 400); }
      if (!v.verified || !v.registrationInfo) return json({ error: "not verified" }, 400);
      const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
      const stmts: D1PreparedStatement[] = [];
      if (ch.s) stmts.push(env.DB.prepare("insert into fin_members (user_id, email) select ?1, null where not exists (select 1 from fin_members)").bind(ch.u));
      stmts.push(env.DB.prepare("insert into fin_passkeys (credential_id, user_id, public_key, counter, transports, device_type, backed_up, label) select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 where exists (select 1 from fin_members where user_id = ?2)")
        .bind(credential.id, ch.u, b64u(credential.publicKey), credential.counter, JSON.stringify(credential.transports ?? []), credentialDeviceType, credentialBackedUp ? 1 : 0, String(body.label ?? "passkey").slice(0, 60)));
      const res = await env.DB.batch(stmts);
      if (res[res.length - 1].meta.changes !== 1) return json({ error: "owner already claimed" }, 409); // lost a claim race
      return json({ ok: true, firstPasskey: ch.s }, 200, { "set-cookie": [await sessionCookie(env, ch.u), setCookie(CHAL, "", 0)] });
    }
    case "/auth/login/options": {
      const opts = await generateAuthenticationOptions({ rpID, userVerification: "preferred" });
      const chal = await sign(env, "chal", { c: opts.challenge, exp: Math.floor(Date.now() / 1000) + 300 });
      return json(opts, 200, { "set-cookie": setCookie(CHAL, chal, 300) });
    }
    case "/auth/login/verify": {
      const ch = await unsign<{ c: string }>(env, "chal", jar[CHAL]);
      if (!ch) return json({ error: "challenge expired" }, 400);
      const resp = body.response as AuthenticationResponseJSON;
      const cred = await env.DB.prepare("select credential_id, user_id, public_key, counter, transports from fin_passkeys where credential_id = ?1").bind(resp?.id ?? "").first<any>();
      if (!cred) return json({ error: "unknown passkey" }, 401);
      let v;
      try {
        v = await verifyAuthenticationResponse({
          response: resp, expectedChallenge: ch.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
          credential: { id: cred.credential_id, publicKey: unb64u(cred.public_key), counter: cred.counter, transports: cred.transports ? JSON.parse(cred.transports) : undefined },
        });
      } catch (e) { return json({ error: String((e as Error).message) }, 401); }
      if (!v.verified) return json({ error: "not verified" }, 401);
      await env.DB.prepare("update fin_passkeys set counter = ?2, last_used_at = ?3 where credential_id = ?1").bind(cred.credential_id, v.authenticationInfo.newCounter, new Date().toISOString()).run();
      return json({ ok: true }, 200, { "set-cookie": [await sessionCookie(env, cred.user_id), setCookie(CHAL, "", 0)] });
    }
    case "/auth/logout":
      return json({ ok: true }, 200, { "set-cookie": setCookie(SESSION, "", 0) });
  }
  return new Response("not found", { status: 404 });
}
