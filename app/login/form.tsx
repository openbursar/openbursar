"use client";
import { useActionState, useState } from "react";
import { sendLogin, verifyCode } from "../actions";
import { Logo } from "@/components/icons";

export function LoginForm({ next, linkError }: { next: string; linkError: boolean }) {
  const [sent, sendAction, sending] = useActionState(sendLogin, {});
  const [verified, verifyAction, verifying] = useActionState(verifyCode, {});
  const [dismissed, setDismissed] = useState<object | null>(null);
  const email = dismissed === sent ? undefined : sent.sent;

  return (
    <div className="auth-card">
      <div className="row"><Logo /><b>OpenBursar</b></div>
      {!email ? (
        <form action={sendAction}>
          <h1>Sign in</h1>
          <p>We&rsquo;ll email you a sign-in link.</p>
          {linkError ? <p className="err mt-2" role="alert">That sign-in link expired or was already used. Request a new one.</p> : null}
          <input type="hidden" name="next" value={next} />
          <div className="field mt-4">
            <label htmlFor="email">Email</label>
            <input id="email" name="email" type="email" className="input input-lg" autoComplete="email" required
              aria-invalid={!!sent.error} aria-describedby={sent.error ? "email-err" : undefined} />
            {sent.error ? <span id="email-err" className="err">{sent.error}</span> : null}
          </div>
          <button className="btn btn-primary btn-lg btn-block" disabled={sending}>{sending ? <span className="spinner" /> : null}Email me a link</button>
        </form>
      ) : (
        <form action={verifyAction}>
          <h1>Check your email</h1>
          <p>We sent a sign-in link to <b>{email}</b>. If the email includes a 6-digit code, you can enter it here instead.</p>
          <input type="hidden" name="email" value={email} />
          <input type="hidden" name="next" value={next} />
          <div className="field mt-4">
            <label htmlFor="code">Code</label>
            <input id="code" name="code" className="input input-lg num" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,8}"
              aria-invalid={!!verified.error} />
            {verified.error ? <span className="err">{verified.error}</span> : null}
          </div>
          <button className="btn btn-primary btn-lg btn-block" disabled={verifying}>{verifying ? <span className="spinner" /> : null}Sign in</button>
          <button type="button" className="btn-link mt-3" onClick={() => setDismissed(sent)}>Use a different email</button>
        </form>
      )}
    </div>
  );
}
