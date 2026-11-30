import { redirect } from "next/navigation";
import { getOwner } from "@/lib/supabase/server";
import { ownerCount } from "@/lib/setup";
import { SetupChecklist } from "@/components/setup";
import { Logo } from "@/components/icons";

export const metadata = { title: "Setup" };
export const dynamic = "force-dynamic";

/** Public until the first owner exists (so a fresh deployment can explain itself); owner-only after. */
export default async function SetupPage() {
  const owner = await getOwner();
  if (!owner && (await ownerCount()) > 0) redirect("/login?next=/setup");
  return (
    <main className="center-page" style={{ paddingTop: "6vh" }}>
      <div style={{ width: "100%", maxWidth: 720 }}>
        <div className="row" style={{ marginBottom: 16 }}><Logo /><b>OpenBursar</b></div>
        <div className="page-head"><div><h1>Welcome to OpenBursar</h1><p className="muted">A few one-time steps and your dashboard will have data.</p></div>
          {owner ? <a className="btn btn-secondary" href="/">Go to dashboard</a> : null}</div>
        <SetupChecklist signedIn={!!owner} ownerEmail={owner?.email} />
      </div>
    </main>
  );
}
