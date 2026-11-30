import { useEffect, useRef, useState } from "hono/jsx";
import { runPlaidLink, savedLinkState } from "./client";
import { island } from "./island";

export const OAuthReturn = island("OAuthReturn", function OAuthReturn() {
  const [state, setState] = useState<"working" | "done" | "error">("working");
  const [msg, setMsg] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const saved = savedLinkState();
    if (!saved) { setState("error"); setMsg("This link session expired. Go back to Settings and connect the bank again."); return; }
    runPlaidLink({
      token: saved.token, connectionId: saved.connectionId, receivedRedirectUri: window.location.href,
      onDone: () => { setState("done"); window.location.replace("/settings#accounts"); },
      onError: (m) => { setState("error"); setMsg(m); },
      onClose: () => undefined,
    }).catch((e) => { setState("error"); setMsg((e as Error).message); });
  }, []);
  return (
    <>
      <h1>{state === "error" ? "Couldn’t finish connecting" : "Finishing your bank connection…"}</h1>
      {state === "working" ? <p className="row"><span className="spinner" />Returning to Plaid to complete the connection.</p> : null}
      {msg ? <p className="err" role="alert">{msg}</p> : null}
      {state === "error" ? <p className="mt-3"><a className="btn btn-secondary" href="/settings#accounts">Back to Settings</a></p> : null}
    </>
  );
});
