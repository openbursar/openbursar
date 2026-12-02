---
slug: "assistant"
title: "Connect your AI assistant"
time: "About 3 minutes"
cost: "Nothing extra from OpenBursar"
needs: "A claimed site with at least one account (demo data works), your passkey device, an assistant that supports remote MCP"
outcome: "Your assistant answering questions from your own data"
time_checked: false  # estimate; time it on a clean account before publishing
---

# Connect your AI assistant

OpenBursar is an MCP server. Any AI assistant that can connect to a remote MCP server with OAuth can read your data through it, after you approve it once with your passkey. This page shows how: first for the personal agents (Duet, Dots and Muse), then for Claude, ChatGPT and terminal agents.

**Time:** about 3 minutes.

## What you need first

- Your OpenBursar site, claimed with a passkey, with at least one account connected. The demo data works too.
- The device that holds your passkey.
- An AI assistant that supports remote MCP servers (see [the list below](#2-add-it-to-your-assistant)).
- An assistant you trust with your whole financial history. Once you approve it, it can read all your balances, transactions and holdings, and what it reads goes to that company's servers under your account's privacy settings there. Use a personal account, not a work or school workspace whose admins can see your chats.

> **Running OpenBursar in Docker on your own machine?** Web and mobile assistants connect from their company's cloud, so they need a public HTTPS address. On `http://localhost:3000`, use a desktop or terminal agent on the same machine instead; see [Local MCP (stdio and localhost)](local-mcp.md).

## 1. Copy your connector address

Your connector address is your site's address followed by `/api/mcp`, for example:

```
https://openbursar.<your-subdomain>.workers.dev/api/mcp
```

In OpenBursar, open **Settings → AI access (MCP)**. The address is in the **Server URL** field, with a copy button. The setup page shows the same address in its last step.

## 2. Add it to your assistant

Pick your assistant below. OpenBursar lets most assistants register themselves (OAuth 2.1 with dynamic client registration), so there are no client IDs or keys to copy.

These steps were checked against each vendor's documentation on 1 December 2026. Claude Duet was also tested with a real OpenBursar site. Steps marked *(unverified)* aren't spelled out in the vendor's docs; follow what your screen shows. Menus move; if a label doesn't match, the vendor's page linked under each heading has the current one.

### Personal agents

These agents work in the background on your behalf. Each runs on an assistant account you already have, so you connect OpenBursar to that account first.

> **Before you connect a personal agent:** it can read your finances whenever one of its tasks needs to, without asking you each time. OpenBursar is read-only and can't move money, but the same agent may also be connected to email, messaging, or apps that pay or buy things. Transaction descriptions and merchant names are written by other people, and a crafted one could try to slip the agent instructions. Think twice before giving one unattended agent both OpenBursar and tools that can send messages or spend money, and revoke OpenBursar (see [Revoke access](#revoke-access)) when you no longer want the agent to have it.

#### Claude Duet

[Anthropic's Duet guide](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet)

Duet runs on your Claude account, and the connectors you've set up in Claude are there in Duet too.

1. Add OpenBursar to Claude as a custom connector, using the [Claude steps below](#claude-web-and-desktop-app).
2. Approve it on the consent page (step 3).
3. Ask Duet a question about your money.

Duet is a research preview, by waitlist, for Pro, Max and Ultra plans in the US, India, Indonesia, Brazil and Japan. It isn't available on Enterprise plans yet.

#### Dots in ChatGPT

[OpenAI's guide to dots](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)

A dot uses the plugins installed and enabled for your ChatGPT account.

1. Add OpenBursar to ChatGPT as a custom MCP server on the web, using the [ChatGPT steps below](#chatgpt).
2. Approve it on the consent page (step 3).
3. Ask your dot a question about your money.

Dots are available on Pro, rolling out to some Plus accounts, and on Business, Enterprise and Edu, for people 18 and over. They aren't available in the European Economic Area, Switzerland or the UK. Adding a custom MCP server has its own plan limits; see ChatGPT below.

#### Muse

[Meta's guide to Muse connectors](https://www.meta.com/help/superintelligence/1687253048996149/)

For a service that isn't in Muse's connector list, you ask Muse to set up a custom connector, and Muse walks you through it.

1. Ask Muse: "Set up a custom connector for `https://<your-site>/api/mcp`", using your connector address from step 1.
2. Follow Muse's prompts. When OpenBursar's consent page opens, approve it (step 3).
3. Ask Muse a question about your money.

Muse keeps a custom connector's details in its Secure Credentials Store. Meta doesn't review custom connectors. What Muse reads from OpenBursar is processed on Meta's servers under your Meta account's settings.

### Claude and ChatGPT

#### Claude (web and desktop app)

[Anthropic's guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

1. Open **Customize > Connectors**, click **+ Add**, then **Add custom connector**.
2. Enter a name, for example "My finances", and paste your connector address.
3. Click **Continue**. For authentication, choose to sign in. If you're asked which OAuth client to use, choose **Register automatically**. *(unverified with OpenBursar: the recommended "published identity" option needs a feature OpenBursar doesn't turn on yet.)*
4. Click **Add**.
5. To use it in a chat, click **+** at the lower left, open **Connectors** and turn it on.

Available on all plans; the Free plan allows one custom connector. On Team and Enterprise plans, an owner adds it under **Organization settings > Connectors** first, and members then click **Connect**.

#### ChatGPT

[OpenAI's guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

1. Go to **Plugins**, select the plus button, then **Add custom MCP server**.
2. Enter a name, and under **Connection** paste your connector address.
3. Configure authentication to use OAuth *(unverified: the guide doesn't name the option)*, tick **I understand and want to continue**, and select **Create as a plugin**.
4. Install the plugin, then start a new conversation.

OpenAI documents custom MCP servers only for **Business, Enterprise and Edu** workspaces, on the web (not mobile). In Business workspaces only admins and owners can create the plugin. Pro accounts can connect custom MCP servers "with read/fetch permissions" only; whether that covers OpenBursar's tools is unverified. Plus and Free aren't mentioned.

### Terminal agents

These run on your own computer and open your browser to sign in, so they also work with a Docker install that only that computer can reach.

#### Claude Code

[docs](https://code.claude.com/docs/en/mcp)

```bash
claude mcp add --transport http openbursar https://<your-site>/api/mcp
```

Then run `/mcp` in a session and sign in when your browser opens. *(unverified)*

#### Gemini CLI

[docs](https://geminicli.com/docs/tools/mcp-server/)

```bash
gemini mcp add --transport http openbursar https://<your-site>/api/mcp
```

Then run `/mcp auth openbursar` and sign in when your browser opens. Sign-in needs a browser on the same machine; it doesn't work over SSH without one. Google replaced Gemini CLI with Antigravity CLI for unpaid-tier and Google One users on 18 June 2026. *(The `gemini mcp add` command is unverified.)*

### Other MCP clients

#### Mistral

[Mistral's guide](https://docs.mistral.ai/le-chat/knowledge-integrations/connectors/mcp-connectors)

1. Open the **Connectors** page, click **+ Add Connector**, and switch to the **Custom MCP Connector** tab.
2. Enter a **Connector name** with no spaces or special characters, for example `openbursar`, and paste your connector address as the **Server URL**.
3. Click **Connect** and complete the sign-in.

Adding connectors is administrator-only. On Free, Pro and Student plans, the account owner is the administrator.

#### VS Code with GitHub Copilot

[docs](https://code.visualstudio.com/docs/copilot/customization/mcp-servers)

1. In the Command Palette, run **MCP: Add Server**.
2. Choose **HTTP (HTTP or Server-Sent Events)**, enter your connector address, and enter a unique server ID such as `openbursar`.
3. Accept the server trust request, then complete the sign-in when asked. *(sign-in unverified: the guide doesn't describe OAuth)*

On Copilot Business and Enterprise, the **MCP servers in Copilot** policy is off by default; your organization must turn it on first. Copilot Free, Pro, Pro+ and Max aren't affected by it.

#### Goose

[docs](https://goose-docs.ai/docs/getting-started/using-extensions)

Run `goose configure`, choose **Add Extension**, then **Remote Extension (Streamable HTTP)**, and give it your connector address. In the desktop app, click **Extensions** in the sidebar, then **Add custom extension** *(the fields for a remote server are unverified)*.

#### Zed

[docs](https://zed.dev/docs/ai/mcp)

Open **Settings → AI → MCP Servers**, click **Add Server**, choose **Add Remote Server**, and enter your connector address. With no `Authorization` header configured, Zed starts the standard MCP sign-in for you.

Other MCP clients work the same way: add a remote (streamable HTTP) server with your connector address and let it sign in with OAuth.

## 3. Approve it on the consent page

Your assistant opens your OpenBursar site in a browser.

1. Sign in with your passkey if asked.
2. Read the consent page. It asks "Allow *app name* to read your finances?" and says where it **Will return to**: a web address such as `claude.ai` or `chatgpt.com` for a web assistant, or "an app on this computer" for a terminal or editor agent.
3. The app chooses its own name, and OpenBursar can't verify it, so go by the **Will return to** line. If that matches the assistant you just added, click **Allow**.

> **Only approve a connection you started in the last minute or two.** For a web assistant, the address must be that assistant's own, such as `claude.ai` or `chatgpt.com`; if it says "an app on this computer" instead, click **Deny**. For a terminal or editor agent, the page can only say "an app on this computer", not which program; if you didn't just start one, click **Deny**. Also click **Deny** for an address you don't recognize or an "Insecure address" warning.

**What you should see now:** your assistant shows the connector as connected. In OpenBursar, **Settings → AI access (MCP)** lists the app under **Connected apps**.

## 4. Ask your first question

Start a new chat and ask:

> Give me an overview of my finances.

More to try:

- "What did I spend on restaurants this quarter vs last quarter?"
- "List my subscriptions and what they cost per month."
- "How has my net worth changed this year? What drove it?"
- "What's my portfolio allocation by asset type, and what are my biggest unrealized gains?"

**What you should see now:** an answer built from your own accounts. Settings → AI access (MCP) shows when the app was last used.

### How recurring charges work

When you ask about subscriptions or bills (or view **Spending → Recurring** and **Overview → Upcoming bills**), OpenBursar's `find_recurring` tool cleans up raw bank recurring streams and adds usage-based vendors on top:

- **Fixed subscriptions and usage-based vendors (`kind`, `charge_count`):** every stream carries `kind: "fixed"` (regular subscriptions, bills and income, with `charge_count: null`) or `kind: "usage"` (outflow vendors whose charges vary over time, such as AI or cloud APIs, detected from posted non-transfer charges over the last 90 days). Usage streams report `frequency: "USAGE_BASED"`, `predicted_next_date: null`, a monthly average across active 30-day windows, and `charge_count` for the number of usage charges in the latest active 30-day window. If a vendor has both a fixed plan and extra usage charges, OpenBursar returns both streams without double-counting the fixed charge in `monthly_outflow`.
- **Cancelled subscriptions drop out automatically:** a fixed stream flips inactive once its predicted next date is more than **1 missed period or 30 days** past (whichever is longer — e.g. 31 days for monthly, 30 days for weekly or biweekly, 366 days for annual), or when its last charge is past one period plus that grace window. `find_recurring` returns active streams by default (`active_only: true`), and `monthly_outflow` / `monthly_inflow` always sum active streams only.
- **No transfer noise or duplicate legs:** transfers between your own accounts, credit-card autopays, and checking-account duplicate legs of card-funded charges are excluded (unless a rule explicitly marks them as non-transfers). The same subscription split across two accounts is merged into one stream.
- **Clean names, currency scope and category overrides:** blank or raw ACH bank descriptions are stripped of bank/ID noise, hidden accounts and other-currency accounts/transactions are left out, and your category overrides and rules apply to both `fixed` and `usage` streams.

If an assistant queries `agent_recurring` directly through `query_sql`, it sees the raw synced stream rows before staleness checks, merging and usage detection; use `find_recurring` for the cleaned list and totals.

## Revoke access

In OpenBursar, open **Settings → AI access (MCP)**. Under **Connected apps**, click **Revoke** next to the app and confirm. It loses access immediately, including any session it has open, and would have to ask you to approve it again.

The connector is read-only. It can't move money, and its `refresh` tool can only start a sync. Transaction descriptions, such as merchant names, are text written by other people, so be careful about combining this connector with tools that can send data elsewhere. See [Security model](security.md).

## Without OAuth: a static token

For scripts, agent frameworks and clients that can't do OAuth, you can use a fixed token instead.

1. Generate a random token, for example with `openssl rand -base64 32`. (It must be at least 16 characters; a shorter one is ignored.) In the Cloudflare dashboard, open **Workers & Pages →** your Worker **→ Settings → Variables and Secrets** and add it as a **Secret** (not a plain-text variable) named `MCP_TOKEN`.
2. Send it with every request as the header `Authorization: Bearer <MCP_TOKEN>`, only over `https://` (or to `localhost` on your own computer). For example, with Claude Code:

   ```bash
   claude mcp add --transport http openbursar https://<your-site>/api/mcp \
     --header "Authorization: Bearer $MCP_TOKEN"
   ```

Anyone who has the token can read all your data and start syncs. It doesn't appear under Connected apps, and it isn't removed by `RESET_OWNER` or a passphrase change. To cut it off, change or delete the secret. Keep it out of shared scripts, screenshots, and any file you commit to GitHub, such as `.env` or an MCP config file. For an assistant that can sign in with OAuth, use that instead: you can then revoke it on its own.

## If something goes wrong

- **The passkey prompt never appears.** Check that your address starts with `https://`. Browsers refuse passkeys on plain HTTP and on network addresses such as `192.168.1.5`; only `localhost` is allowed without HTTPS.
- **The connector stopped working after I changed my site's address.** Add it again with the new address. Passkeys are tied to the address too, so you also need to claim the site again; see [Set up OpenBursar on Cloudflare](setup.md#2-claim-the-site).
- **I reset the owner with `RESET_OWNER` and my assistant was signed out.** Resetting signs out every connected app. After you claim the site again, approve each assistant again.
- **A web assistant can't reach my Docker install.** Open `https://<your-host>/healthz` from outside your network, and check that `BASE_URL` matches the address exactly, with no trailing path. See [Running OpenBursar in Docker](docker.md).
