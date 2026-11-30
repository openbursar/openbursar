import { OAuthReturn } from "../../islands/oauth-return";

/** Plaid sends OAuth banks (Chase, Bank of America, ...) back here; register this URL in Plaid → Developers → API. */
export function PlaidOAuthReturnPage() {
  return (
    <main className="center-page">
      <div className="auth-card wide"><OAuthReturn /></div>
    </main>
  );
}
