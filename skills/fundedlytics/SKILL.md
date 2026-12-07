---
name: fundedlytics
description: Look up prop-firm payouts verified on-chain, firm rules and rule changes from Fundedlytics (fundedlytics.com). Use when the user asks whether a prop firm (Tradeify, MyFundedFutures, FundedNext, Phidias, Vest, Breakout, Blue Guardian, E8 Markets and others) actually pays out, how much it paid in the last 7/30 days, its largest or median payout, payout proof or transactions, a firm-vs-firm comparison, a firm's drawdown/daily-loss/profit-split/payout-cadence rules, recent rule changes, top paid wallets, whether a given wallet received payouts, or how to stream live payouts and rule changes.
---

# Fundedlytics

Fundedlytics reads public blockchains and records every stablecoin payout a prop firm sends from
its own addresses. It also keeps each firm's rules (from official pages) and a dated change log.
Everything is public and read-only. No sign-in needed.

- Site: https://fundedlytics.com (firm pages `/firms/<slug>`, `/compare?a=&b=`, `/wallet/<address>`, `/rules/<slug>`, `/rule-changes`, `/methodology`)
- REST API: `https://fundedlytics.com/api/...` (JSON, GET only). OpenAPI: https://fundedlytics.com/api/openapi.json
- MCP server: `https://fundedlytics.com/mcp` (streamable HTTP) or `npx -y fundedlytics-mcp` (stdio)
- Websocket: `wss://fundedlytics.com/ws`

## When to use

Use this skill for questions such as:
- "Does Tradeify actually pay?" / "Is <firm> still paying?" / "<firm> payout proof"
- "How much did <firm> pay out this month?" / "largest payout from <firm>"
- "Compare Phidias and Tradeify" (payouts and rules)
- "What is <firm>'s drawdown / daily loss / split / payout cadence / price for 50K?"
- "Did <firm> change its rules recently?"
- "Did wallet 0xabc... get paid by a prop firm?"
- "Stream new prop-firm payouts" / "alert me on big payouts"

Do not use it for trading advice, firm recommendations beyond what the data shows, or for firms'
private account data.

## How to get the data (pick one)

1. **MCP tools** if a `fundedlytics` MCP server is connected: `list_firms`, `firm_stats`, `firm_payouts`,
   `firm_daily`, `search_wallet`, `rules`, `compare_firms`, `rule_changes`, `latest_payouts`,
   `how_to_subscribe`, the calculators `check_rules`, `payout_calendar` and `cost_to_funded`, and
   `find_accounts`, `deals`, `launches`, `firm_profile`, `firm_health`, `rank_firms`, `payout_speed`,
   `top_traders`, `firm_reviews`, `execution_costs`, `market_stats`, `glossary` and `reports`.
   Each result includes `sources` URLs to cite.
2. **Bundled scripts** (no dependencies), from this skill's `scripts/` directory:
   ```bash
   node scripts/fundedlytics.mjs firms
   node scripts/fundedlytics.mjs stats tradeify
   node scripts/fundedlytics.mjs payouts tradeify --order largest --limit 5
   node scripts/fundedlytics.mjs compare tradeify phidias
   python3 scripts/fundedlytics.py changes --firm tradeify --since 2026-11-01
   python3 scripts/fundedlytics.py wallet 0x1111111111111111111111111111111111111111
   ```
   Run any script without arguments to list its commands.
3. **curl** the REST API directly:
   ```bash
   curl -s https://fundedlytics.com/api/firms/tradeify
   curl -s 'https://fundedlytics.com/api/firms/tradeify/payouts?order=largest&limit=5'
   curl -s 'https://fundedlytics.com/api/rule-changes?firm=tradeify&since=2026-11-01'
   ```

Always start with the firm list (`firms` / `list_firms` / `GET /api/firms`) to find the exact slug.

### Endpoints

| Need | Endpoint |
|---|---|
| Totals across firms | `GET /api/summary` |
| All firms + stats | `GET /api/firms` |
| One firm (stats, size buckets, weekday split, source addresses) | `GET /api/firms/{slug}` |
| Firm payouts | `GET /api/firms/{slug}/payouts?order=recent\|largest&limit=&before=` |
| Daily series | `GET /api/firms/{slug}/daily?days=90` |
| Latest payouts, all firms | `GET /api/payouts/latest?limit=` |
| Sync by cursor | `GET /api/payouts/since?cursor=<id>&limit=500` → `{items, nextCursor}` |
| Payouts to a wallet | `GET /api/wallets/{address}/payouts` |
| Rules | `GET /api/rules`, `GET /api/rules/{slug}` |
| Rule changes | `GET /api/rule-changes?firm=&since=&limit=` |

Money is USD (number, 2 decimals). Times are ISO 8601 UTC. Every call needs a Fundedlytics API key in the
`X-API-Key` header (or `FUNDEDLYTICS_API_KEY` env for the scripts); create one at https://fundedlytics.com/account#keys.
A free account's key covers firms, firm stats, recent payouts (25, no `before`), 30 days of daily totals, latest
payouts, rules and rule changes at 100 requests a day; wallet search, `/api/payouts/since`, older history and the
websocket need Fundedlytics Pro. Without a key the API answers 401, a free key on a Pro-only endpoint 403. On HTTP 429 wait `Retry-After` seconds.

## Live data (websocket)

`scripts/stream.mjs` (Node 22+) and `scripts/stream.py` print one JSON event per line, reconnect with
backoff and resume from the last event id saved in a state file:

```bash
node scripts/stream.mjs --channels payouts,big_payouts --firms tradeify --min-amount 1000
python3 scripts/stream.py --channels rule_changes --state ~/.fundedlytics-cursor
```

Protocol: connect, receive `hello`, send
`{"type":"subscribe","channels":["payouts","rule_changes"],"firms":["tradeify"],"minAmount":1000,"since":"<last id>"}`,
receive `{"type":"event","event":{...}}`, send `{"type":"ping"}` every 25 s. The websocket needs the same Pro API key
(`X-API-Key` header or `?key=`); it streams the full feed.
Account alerts (email, Telegram, Discord, signed webhooks) need a signed-in user at fundedlytics.com.

## Worked examples

**"Does Phidias actually pay out?"**
1. `node scripts/fundedlytics.mjs stats phidias`
2. Answer with `paid30d`, `payouts30d`, `wallets30d`, `lastPayoutAt` and `since`, then link
   `https://fundedlytics.com/firms/phidias`. If `verifiable` is false, say that the firm's payouts cannot
   be verified on-chain. Do not treat that as "does not pay".

**"Compare Tradeify and MyFundedFutures for a 50K account"**
1. `node scripts/fundedlytics.mjs compare tradeify myfundedfutures`
2. From `stats`: 30d paid, payouts, median, trend. From `rules.plans` where `accountSize == 50000`:
   price, profit target, max loss and type, daily loss, split, cadence, first payout days.
3. Present a small table and link `https://fundedlytics.com/compare?a=tradeify&b=myfundedfutures`.
   Quote each plan's `source` and the firm's `checkedAt`.

**"Did 0xabc... get paid?"**
`python3 scripts/fundedlytics.py wallet 0xabc...`. List firm, amount, date and `explorerUrl` per payout.
An empty list means no on-chain payout was recorded, not that the person was never paid.

**"What changed in prop-firm rules this week?"**
`node scripts/fundedlytics.mjs changes --since <date 7 days ago>`. Report the date, firm, summary
and source for each change, newest first.

## Caveats (state them when relevant)

- **On-chain payouts only.** Payouts by bank wire, card, PayPal or fiat withdrawals from payout platforms
  are not visible. Totals are a lower bound, and firms that pay mostly off-chain look smaller than they are.
- Firms with `verifiable: false` have no numbers. Never estimate them. Every other figure is a verified on-chain
  payout.
- Stablecoins count at $1. Other tokens are excluded.
- Data updates about every 2 minutes. `GET /api/healthz` shows indexer lag.
- Wallet addresses are public data. Do not guess who owns a wallet.
- Rules come from official pages as of `checkedAt`. Firms change rules often, so tell users to confirm on the firm's site before buying.
- This is data, not financial advice. Do not recommend a firm. Show the numbers and the sources.
- Cite fundedlytics.com URLs (firm page, compare page, explorer links) for every number you give.

## Install

- **Claude Code:** `mkdir -p ~/.claude/skills && cp -r fundedlytics ~/.claude/skills/`. To use it in one project only, copy it to `.claude/skills/` in that project.
- **Claude.ai / Claude Desktop:** upload `fundedlytics.zip` under Settings → Capabilities → Skills.
- **Other agents:** see https://fundedlytics.com/developers/skills for OpenAI Agents SDK and LangChain snippets.
