#!/usr/bin/env bash
# Local test of the RESET_OWNER recovery path (run from cloudflare-spike/, needs `wrangler dev` helpers below).
cd "$(dirname "$0")/.."
export CLOUDFLARE_API_TOKEN=proxy-injected CLOUDFLARE_ACCOUNT_ID=5fcbce818fdff48a0437f74251402424 WRANGLER_SEND_METRICS=false
LOG=/tmp/claude-0/-home-user/1ddcf621-f97f-5cd4-9817-bffbf458be68/scratchpad/dev.log
restart() { pkill -f "wrangler dev"; sleep 2; (nohup npx wrangler dev --local --port 8787 > $LOG 2>&1 &); sleep 25; }
npx wrangler d1 execute openbursar-spike --local --command "delete from fin_passkeys; delete from fin_members; delete from fin_settings where key='reset_applied';" >/dev/null 2>&1
sed -i '/RESET_OWNER/d' .dev.vars
restart
TOK=$(node scripts/passkey-flow.mjs http://localhost:8787 local-setup-code-123 2>&1 | grep MCP_TOKEN | cut -d= -f2)
mcp() { curl -s -o /dev/null -w "%{http_code}" -X POST localhost:8787/api/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H "authorization: Bearer $TOK" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; }
echo "MCP with token before reset: $(mcp)"
echo "owner rows before reset: $(npx wrangler d1 execute openbursar-spike --local --json --command 'select count(*) n from fin_members' 2>/dev/null | grep -o '"n": [0-9]*')"
echo 'RESET_OWNER=reset-1' >> .dev.vars
restart
echo "login page after reset: $(curl -s localhost:8787/login | grep -o 'Claim this OpenBursar')"
echo "MCP with old token after reset: $(mcp)"
echo "dashboard without session after reset: $(curl -s -o /dev/null -w '%{http_code}' localhost:8787/)"
sed -i '/RESET_OWNER/d' .dev.vars
