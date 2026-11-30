"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { addPasskey, explain, passkeysSupported } from "./passkey-client";

/** "Add another passkey" (Settings -> Security). Runs the same ceremony as the first one, with the owner's session. */
export function AddPasskey() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form className="row mt-3" onSubmit={async (e) => {
      e.preventDefault();
      const label = String(new FormData(e.currentTarget).get("label") ?? "").trim();
      setBusy(true); setError(null);
      try {
        if (!passkeysSupported()) throw new Error("This browser can't use passkeys.");
        await addPasskey(label || undefined);
        e.currentTarget.reset();
        router.refresh();
      } catch (err) { setError(explain(err)); }
      setBusy(false);
    }}>
      <input className="input" name="label" placeholder="Name, e.g. Phone" aria-label="Name for the new passkey" maxLength={60} style={{ width: 200 }} />
      <button className="btn btn-secondary btn-sm" disabled={busy}>{busy ? <span className="spinner" /> : null}Add a passkey</button>
      {error ? <span className="err" role="alert">{error}</span> : null}
    </form>
  );
}
