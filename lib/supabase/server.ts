import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "../env";
import { admitOwner } from "../auth";

export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(env.supabaseUrl, env.supabaseKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          // Called from a Server Component; the proxy refreshes the session instead.
        }
      },
    },
  });
}

export type Owner = { id: string; email: string };

/** Current signed-in owner, or null. */
export async function getOwner(): Promise<Owner | null> {
  // Local UI development without a Supabase project. Never active in production builds.
  if (process.env.NODE_ENV !== "production" && process.env.DEV_OWNER_BYPASS === "1") {
    return { id: "00000000-0000-0000-0000-000000000000", email: "dev@localhost" };
  }
  // Not configured yet (e.g. a fresh deploy before the Supabase integration is linked):
  // nobody can be signed in; callers fall through to /setup, which explains what's missing.
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL && !process.env.SUPABASE_URL) return null;
  let data;
  try {
    const sb = await supabaseServer();
    ({ data } = await sb.auth.getUser());
  } catch {
    return null;
  }
  const u = data.user;
  if (!u?.email) return null;
  try {
    if (!(await admitOwner(u))) return null;
  } catch {
    return null; // database not reachable yet
  }
  return { id: u.id, email: u.email };
}

/** For pages and server actions: redirect to /login unless an owner is signed in. */
export async function requireOwner(next = "/"): Promise<Owner> {
  const o = await getOwner();
  if (!o) redirect(`/login?next=${encodeURIComponent(next)}`);
  return o;
}
