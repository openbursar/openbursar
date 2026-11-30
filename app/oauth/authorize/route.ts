import { checkAdminPassword } from "@/lib/auth";
import { randomToken, sha256hex } from "@/lib/crypto";
import { db } from "@/lib/db";
import { esc, page } from "@/lib/html";

const FIELDS = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource", "response_type"] as const;
type Params = Partial<Record<(typeof FIELDS)[number], string>>;

async function validate(p: Params): Promise<{ error?: string; clientName?: string | null }> {
  if (p.response_type !== "code") return { error: "response_type must be code" };
  if (!p.code_challenge || p.code_challenge_method !== "S256") return { error: "PKCE (S256) is required" };
  if (!p.client_id || !p.redirect_uri) return { error: "client_id and redirect_uri are required" };
  const [client] = await db()<{ redirect_uris: string[]; client_name: string | null }[]>`
    select redirect_uris, client_name from fin.oauth_clients where client_id = ${p.client_id}`;
  if (!client) return { error: "unknown client_id" };
  if (!client.redirect_uris.includes(p.redirect_uri)) return { error: "redirect_uri not registered for this client" };
  return { clientName: client.client_name };
}

function form(p: Params, clientName: string | null | undefined, error?: string) {
  const hidden = FIELDS.map((f) => `<input type="hidden" name="${f}" value="${esc(p[f] ?? "")}">`).join("");
  return page(
    "Authorize access",
    `<h1>Allow access to your finances?</h1>
<p><b>${esc(clientName || "An MCP client")}</b> wants read-only access to your accounts, transactions and holdings,
and permission to trigger a data refresh.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post">${hidden}
<input type="password" name="password" placeholder="Admin password" autofocus required>
<button type="submit">Allow</button></form>`,
  );
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const p: Params = Object.fromEntries(FIELDS.map((f) => [f, sp.get(f) ?? undefined]));
  const v = await validate(p);
  if (v.error) return page("Authorization error", `<h1>Can't authorize</h1><p class="err">${esc(v.error)}</p>`);
  return form(p, v.clientName);
}

export async function POST(req: Request) {
  const fd = await req.formData();
  const p: Params = Object.fromEntries(FIELDS.map((f) => [f, (fd.get(f) as string) || undefined]));
  const v = await validate(p);
  if (v.error) return page("Authorization error", `<h1>Can't authorize</h1><p class="err">${esc(v.error)}</p>`);

  const pw = await checkAdminPassword(String(fd.get("password") ?? ""));
  if (!pw.ok) return form(p, v.clientName, pw.locked ? "Too many attempts. Try again in 15 minutes." : "Wrong password.");

  const code = randomToken(32);
  await db()`
    insert into fin.oauth_codes (code_hash, client_id, redirect_uri, code_challenge, scope, resource, expires_at)
    values (${sha256hex(code)}, ${p.client_id!}, ${p.redirect_uri!}, ${p.code_challenge!}, ${p.scope ?? null},
            ${p.resource ?? null}, now() + interval '5 minutes')`;
  const to = new URL(p.redirect_uri!);
  to.searchParams.set("code", code);
  if (p.state) to.searchParams.set("state", p.state);
  return new Response(null, { status: 302, headers: { location: to.toString(), "cache-control": "no-store" } });
}
