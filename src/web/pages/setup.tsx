import { requestOrigin } from "@/lib/owner";
import { SetupChecklist } from "../../ui/setup";
import type { C } from "../ctx";

/** Owner-only. A fresh deployment sends the visitor to /login first, where the owner is claimed with the setup code. */
export async function SetupPage(c: C) {
  return (
    <main className="center-page" style={{ paddingTop: "6vh" }}>
      <div style={{ width: "100%", maxWidth: 720 }}>
        <div className="bare-mast">
          <span className="word"><span className="word-b" aria-hidden="true">B</span>OpenBursar</span>
          <div className="dbl" />
        </div>
        <div className="page-head"><div><h1>Welcome to OpenBursar</h1><p className="muted">A few one-time steps and your dashboard will have data.</p></div>
          <a className="btn btn-secondary" href="/">Go to dashboard</a></div>
        <SetupChecklist signedIn site={requestOrigin(c.req.raw)} />
      </div>
    </main>
  );
}
