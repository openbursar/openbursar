import { OAuthReturn } from "./return";

export const metadata = { title: "Finishing bank connection" };

/** Plaid sends OAuth banks (Chase, Bank of America, ...) back here; register this URL in Plaid → Developers → API. */
export default function PlaidOAuthReturnPage() {
  return (
    <main className="center-page">
      <div className="auth-card wide"><OAuthReturn /></div>
    </main>
  );
}
