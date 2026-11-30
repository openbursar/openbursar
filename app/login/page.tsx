import { redirect } from "next/navigation";
import { getOwner } from "@/lib/supabase/server";
import { LoginForm } from "./form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const sp = await searchParams;
  if (await getOwner()) redirect(sp.next?.startsWith("/") ? sp.next : "/");
  return (
    <main className="center-page">
      <LoginForm next={sp.next ?? "/"} linkError={sp.error === "link"} />
      <p className="auth-foot">This is a private deployment.</p>
    </main>
  );
}
