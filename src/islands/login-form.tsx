import { useEffect, useState } from "hono/jsx";
import { island } from "./island";
import { claimOwner, explain, passkeysSupported, signInWithPasskey } from "./passkey-client";

/** Sign in with a passkey, or (first run) claim this instance with the setup code and create the first passkey. */
export const LoginForm = island("LoginForm", function LoginForm({ mode, next, problem }: { mode: "signin" | "claim"; next: string; problem?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);
  useEffect(() => setSupported(passkeysSupported()), []);

  const go = async (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      window.location.assign(next);
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  };

  return (
    <div className="auth-card">
      <div className="bare-mast">
        <span className="word"><span className="word-b" aria-hidden="true">B</span>OpenBursar</span>
        <div className="dbl" />
      </div>
      {problem ? (
        <>
          <h1>Almost there</h1>
          <div className="errbox mt-4" role="alert">{problem}</div>
        </>
      ) : mode === "claim" ? (
        <form onSubmit={(e) => { e.preventDefault(); const code = String(new FormData(e.currentTarget as HTMLFormElement).get("code") ?? ""); void go(() => claimOwner(code, "First passkey")); }}>
          <h1>Set up OpenBursar</h1>
          <p>You&rsquo;re the first one here. Enter the setup code you chose when you deployed, then create a passkey. It becomes the way you sign in.</p>
          <div className="field mt-4">
            <label htmlFor="code">Setup code</label>
            <input id="code" name="code" type="password" className="input input-lg" autoComplete="off" required minLength={1}
              aria-invalid={!!error} aria-describedby={error ? "login-err" : undefined} />
            <span className="help">The OWNER_PASSPHRASE value of your deployment.</span>
          </div>
          {error ? <p id="login-err" className="err mb-2" role="alert">{error}</p> : null}
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !supported}>{busy ? <span className="spinner" /> : null}Create passkey</button>
        </form>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void go(signInWithPasskey); }}>
          <h1>Sign in</h1>
          <p>Use your passkey (Face ID, Touch ID, Windows Hello, or your password manager).</p>
          {error ? <p id="login-err" className="err mt-2" role="alert">{error}</p> : null}
          <button className="btn btn-primary btn-lg btn-block mt-4" disabled={busy || !supported}>{busy ? <span className="spinner" /> : null}Sign in with passkey</button>
        </form>
      )}
      {!supported && !problem ? <p className="err mt-2" role="alert">This browser can&rsquo;t use passkeys. Try a current version of Chrome, Safari, Edge or Firefox.</p> : null}
      {mode === "signin" && !problem ? (
        <details className="mt-4">
          <summary className="btn-link">Lost your passkey?</summary>
          <p className="help mt-2">Set or change the <code>RESET_OWNER</code> environment variable or secret where OpenBursar is hosted to any new value, restart or redeploy if needed, and reload this page. You can then set up again with your setup code. Bank connections and data are kept.</p>
        </details>
      ) : null}
    </div>
  );
});
