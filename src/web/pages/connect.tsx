import type { C } from "../ctx";
import { listGrants } from "@/lib/auth/grants";
import { mcpToolCount } from "@/lib/mcp";
import { authEnv, requestOrigin } from "@/lib/owner";
import { ConnectClients, ConnectWatcher, CopyAddressButton } from "../../islands/connect-ai";
import { isLocalOrigin, mcpUrl } from "../../ui/connect-ai";
import { CONNECT_GUIDES } from "../../ui/connect-guides";
import { IconKey } from "../../ui/icons";

export async function ConnectAiPage(c: C) {
  const [grants, toolCount] = await Promise.all([
    listGrants(authEnv()).catch(() => []),
    mcpToolCount(),
  ]);
  const origin = requestOrigin(c.req.raw);
  const url = mcpUrl(origin);
  const isLocal = isLocalOrigin(origin);

  return (
    <>
      <div className="pagehead">
        <div>
          <span className="lab"><a className="cy-back" href="/settings">Settings</a> / AI access</span>
          <h1>Connect your AI</h1>
        </div>
      </div>
      <div className="lede">
        <p className="said">Let the AI you already use read your finances. Paste one address into it. It can read your accounts; changes stay with you.</p>
      </div>

      <section className="sec is-strong im-sec is-now">
        <div className="sec-m im-m"><span className="im-n">1</span><span className="lab">Copy your address</span></div>
        <div className="sec-b">
          <div className="se-url cy-url">
            <div className="se-uf">
              <span className="lab">Your address</span>
              <div className="se-uv">{url}</div>
            </div>
            <CopyAddressButton value={url} />
          </div>
          <p className="cy-key">
            <IconKey />
            <span>
              <b>You will be asked for your passkey.</b> When your assistant connects, it opens this site. You confirm with your passkey and choose Allow. Keep the device that holds your passkey nearby.
            </span>
          </p>
        </div>
      </section>

      <section className="sec im-sec">
        <div className="sec-m im-m"><span className="im-n">2</span><span className="lab">Add it to your assistant</span></div>
        <div className="sec-b">
          <ConnectClients groups={CONNECT_GUIDES.groups} url={url} isLocal={isLocal} />
          <div className="se-foot">
            <p className="said">Steps were last checked on {CONNECT_GUIDES.checkedDate}.</p>
            <a className="card-link" href="https://github.com/openbursar/openbursar/blob/main/docs/connect-your-assistant.md" target="_blank" rel="noreferrer">
              Full guide, with plan limits
            </a>
          </div>
        </div>
      </section>

      <section className="sec im-sec">
        <div className="sec-m im-m"><span className="im-n">3</span><span className="lab">Allow it, then ask</span></div>
        <div className="sec-b">
          <div className="sec-h"><h2>This page updates when an assistant connects.</h2></div>
          <ConnectWatcher initialGrantIds={grants.map((g) => g.id)} />
          <p className="lab cy-tl">Then try one of these</p>
          <ul className="cy-ask">
            <li className="said">What did I spend on groceries last month?</li>
            <li className="said">How has my net worth changed this year?</li>
            <li className="said">Which subscriptions renew in the next two weeks?</li>
          </ul>
          <div className="se-foot">
            <p className="said">Read-only: {toolCount} {toolCount === 1 ? "tool" : "tools"}, none can move money.</p>
            <a className="card-link" href="/settings#ai">See and revoke connected apps</a>
          </div>
        </div>
      </section>
    </>
  );
}
