import { redirect } from "next/navigation";
import { MIN_PASSPHRASE, safeNext } from "@/lib/auth/core";
import { ownerId } from "@/lib/auth/store";
import { authEnv, getOwner } from "@/lib/owner";
import { LoginForm } from "./form";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  if (await getOwner()) redirect(next);

  let claimed = true;
  let problem: string | undefined;
  try {
    const env = authEnv();
    claimed = !!(await ownerId(env.DB));
    if (!claimed && (env.OWNER_PASSPHRASE?.length ?? 0) < MIN_PASSPHRASE) {
      problem = `OWNER_PASSPHRASE isn't set (or is shorter than ${MIN_PASSPHRASE} characters). Add it as a secret in Cloudflare (Worker → Settings → Variables and Secrets), then reload this page.`;
    }
  } catch {
    problem = "The database isn't ready. Redeploy so the build applies the migrations, then reload this page.";
  }
  return (
    <main className="center-page">
      <LoginForm mode={claimed ? "signin" : "claim"} next={next} problem={problem} />
      <p className="auth-foot">This is a private deployment.</p>
    </main>
  );
}
