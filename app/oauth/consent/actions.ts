"use server";
import { redirect } from "next/navigation";
import { getOwner, supabaseServer } from "@/lib/supabase/server";

export async function decide(form: FormData) {
  if (!(await getOwner())) redirect("/login");
  const id = String(form.get("authorization_id") ?? "");
  const allow = form.get("decision") === "allow";
  const sb = await supabaseServer();
  const res = allow
    ? await sb.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
    : await sb.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
  if (res.error || !res.data?.redirect_url) redirect(`/oauth/consent?authorization_id=${encodeURIComponent(id)}&expired=1`);
  redirect(res.data.redirect_url);
}
