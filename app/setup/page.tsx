import { requireOwner } from "@/lib/owner";
import { SetupChecklist } from "@/components/setup";
import { Logo } from "@/components/icons";

export const metadata = { title: "Setup" };
export const dynamic = "force-dynamic";

/** Owner-only. A fresh deployment sends the visitor to /login first, where the owner is claimed with the setup code. */
export default async function SetupPage() {
  await requireOwner("/setup");
  return (
    <main className="center-page" style={{ paddingTop: "6vh" }}>
      <div style={{ width: "100%", maxWidth: 720 }}>
        <div className="row" style={{ marginBottom: 16 }}><Logo /><b>OpenBursar</b></div>
        <div className="page-head"><div><h1>Welcome to OpenBursar</h1><p className="muted">A few one-time steps and your dashboard will have data.</p></div>
          <a className="btn btn-secondary" href="/">Go to dashboard</a></div>
        <SetupChecklist signedIn />
      </div>
    </main>
  );
}
