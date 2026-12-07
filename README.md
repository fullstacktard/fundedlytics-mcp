# Fundedlytics MCP server

[![fullstacktard/fundedlytics-mcp MCP server](https://glama.ai/mcp/servers/fullstacktard/fundedlytics-mcp/badges/score.svg)](https://glama.ai/mcp/servers/fullstacktard/fundedlytics-mcp)

Prop firm intelligence for AI agents, from [Fundedlytics](https://fundedlytics.com): firm rankings, rules side by side,
a dated rule-change log, checks of your trades against a plan's rules, cost to get funded, live deals, and on-chain
payouts per firm. 26 read-only tools. Every result includes `sources` URLs to cite.

This repo holds the MCP server (npm package [`fundedlytics-mcp`](https://www.npmjs.com/package/fundedlytics-mcp)) and
the [Fundedlytics agent skill](skills/fundedlytics/SKILL.md).

## Connect

**Remote (recommended):** `https://fundedlytics.com/mcp` (streamable HTTP). Clients that support MCP OAuth sign in with
a Fundedlytics account. Other clients send an API key in the `X-API-Key` header (or `Authorization: Bearer <key>`).

**Local (stdio, Node 20+):**

```bash
FUNDEDLYTICS_API_KEY=YOUR_FUNDEDLYTICS_KEY npx -y fundedlytics-mcp
```

Any free account can create an API key at https://fundedlytics.com/account#keys (free plan: every tool except
`search_wallet`, recent history, 100 requests a day; Fundedlytics Pro: every tool, full history, higher limits).
Without a key or sign-in, `initialize`, `tools/list`, `resources/list` and the other discovery calls work (rate limited
per IP), and a `tools/call` returns a tool error that links to https://fundedlytics.com/developers for a free key.

Also listed as:

- Official MCP Registry: `com.fundedlytics/mcp`
- Claude connectors directory: https://claude.ai/directory/connectors/fundedlytics
- Glama: https://glama.ai/mcp/servers/fullstacktard/fundedlytics-mcp (server) and
  https://glama.ai/mcp/connectors/com.fundedlytics/mcp (remote connector). On Glama you can browse the tools, check the
  quality score and try the server in the browser with the [MCP Inspector](https://glama.ai/mcp/inspector).

## Install

Replace `YOUR_FUNDEDLYTICS_KEY` with your key. One-click links and copy buttons for every client:
https://fundedlytics.com/developers#install

**Claude Code**

```bash
claude mcp add --transport http fundedlytics https://fundedlytics.com/mcp --header "X-API-Key: YOUR_FUNDEDLYTICS_KEY"
```

**Claude.ai and Claude Desktop (hosted):** Customize, Connectors, Add, Add custom connector. URL
`https://fundedlytics.com/mcp`, then choose API key (send as `x-api-key`) or add an `x-api-key` request header with your key.

**Claude Desktop (local):** Settings, Developer, Edit Config, then in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "fundedlytics": {
      "command": "npx",
      "args": ["-y", "fundedlytics-mcp"],
      "env": { "FUNDEDLYTICS_API_KEY": "YOUR_FUNDEDLYTICS_KEY" }
    }
  }
}
```

**Cursor:** `.cursor/mcp.json` or `~/.cursor/mcp.json`

```json
{ "mcpServers": { "fundedlytics": { "url": "https://fundedlytics.com/mcp", "headers": { "X-API-Key": "YOUR_FUNDEDLYTICS_KEY" } } } }
```

**VS Code:** `.vscode/mcp.json` (VS Code asks for the key once)

```json
{
  "inputs": [{ "type": "promptString", "id": "fundedlytics-key", "description": "Fundedlytics API key", "password": true }],
  "servers": {
    "fundedlytics": { "type": "http", "url": "https://fundedlytics.com/mcp", "headers": { "X-API-Key": "${input:fundedlytics-key}" } }
  }
}
```

**Windsurf:** `mcp_config.json` (note `serverUrl`)

```json
{ "mcpServers": { "fundedlytics": { "serverUrl": "https://fundedlytics.com/mcp", "headers": { "X-API-Key": "YOUR_FUNDEDLYTICS_KEY" } } } }
```

**Cline:** `cline_mcp_settings.json`

```json
{ "mcpServers": { "fundedlytics": { "type": "streamableHttp", "url": "https://fundedlytics.com/mcp", "headers": { "X-API-Key": "YOUR_FUNDEDLYTICS_KEY" } } } }
```

**Zed:** settings file

```json
{ "context_servers": { "fundedlytics": { "url": "https://fundedlytics.com/mcp", "headers": { "X-API-Key": "YOUR_FUNDEDLYTICS_KEY" } } } }
```

**Gemini CLI**

```bash
gemini mcp add --transport http --scope user --header "X-API-Key: YOUR_FUNDEDLYTICS_KEY" fundedlytics https://fundedlytics.com/mcp
```

## Tools

| Tool | What it answers |
|---|---|
| `list_firms` | The full directory: every firm with 7d, 30d and all-time payouts; start here for slugs |
| `firm_stats` | Payout statistics only, for one firm: totals, median and largest payout, trend, size split, repeat payees, source addresses |
| `firm_payouts` | A firm's recent or largest payouts with explorer links |
| `firm_daily` | Daily payout series for 1 to 365 days |
| `latest_payouts` | Newest payouts across firms |
| `search_wallet` | All payouts to one wallet across firms (Pro) |
| `rules` | A firm's plans and rules, with its change log |
| `compare_firms` | 2 to 4 firms side by side: payouts and rules |
| `rule_changes` | Dated rule-change log by firm or since a date |
| `check_rules` | Would these trades or days break a plan's rules |
| `payout_calendar` | Next eligible payout dates per plan |
| `cost_to_funded` | Expected cost to get funded from a pass rate you give |
| `find_accounts` | Every buyable account across firms: list price, deal price, rules, official source |
| `deals` | Live deals the firms publish (API keys: plus our codes, with the site's disclosure) |
| `launches` | New plans, account sizes and platforms |
| `firm_profile` | The one-call overview of one firm: stats, plans, health, deals, links |
| `firm_health` | Warning signs, payout pace against baseline, rule changes by impact |
| `rank_firms` | Ranks firms by the Fundedlytics score or a chosen basis (best, cheapest, instant funding, static drawdown), with what each is based on. Was `best_firms` (API keys can still call it until 5 Jan 2027) |
| `payout_speed` | First-payout waits that firms publish |
| `top_traders` | Repeat payees, top 10% share and largest payouts (wallets only, no names) |
| `firm_reviews` | Trustpilot score and review count |
| `execution_costs` | Published spreads and commissions, cost estimates, reported slippage |
| `market_stats` | Industry totals, change, share by firm and market |
| `glossary` | Prop-firm rule terms in plain English |
| `reports` | Latest Fundedlytics research reports |
| `how_to_subscribe` | How to get live data: websocket, alerts, webhooks (API-key connections only) |

With an API key, firm tools (`firm_stats`, `firm_payouts`, `firm_daily`, `rules`, each `compare_firms` entry) include `offer` (a referral code or `null`) and `affiliate`; `list_firms` includes an `offers` map. OAuth connections get the same tools without these fields, with the firm's official website as its link.
Every price, plan, deal and published-cost row carries `verified`: `verified` (two reads of the firm's page agree, with `checked_at`), `unverified` (not checked yet; say so when quoting) or `held` (the reads disagree: its figures are `null`, with a `note`, and it never ranks in `rank_firms` or `payout_speed`; `check_rules` gives no verdict on a held plan).
**Resources:** `fundedlytics://firms`, `fundedlytics://firms/{slug}`, `fundedlytics://methodology`.

## Environment (stdio)

| Env | Default |
|---|---|
| `FUNDEDLYTICS_API_URL` | `https://fundedlytics.com` |
| `FUNDEDLYTICS_API_KEY` | none. Required: a Fundedlytics API key (free or Pro) |
| `FUNDEDLYTICS_SITE_URL` | `https://fundedlytics.com` (used in source links) |
| `FUNDEDLYTICS_APP_URL` | `FUNDEDLYTICS_SITE_URL`. Where tools read the site's own JSON (`/accounts/data`, `/best-prop-firms/data`, `/stats/data`, `/glossary/data`, `/reports/data`, `/firms/<slug>/traders/data`); falls back to the site URL |
| `HUB_URL` | `FUNDEDLYTICS_SITE_URL`. Where `firm_reviews` and `execution_costs` read the hub's public `/hub/trustpilot` and `/hub/execution/firm/<slug>`; falls back to the site URL |
| `FUNDEDLYTICS_AFFILIATES_FILE` | none. Hosted server: path to `data/affiliates.json`. Firm tools then return `offer: {code, link, discountText, disclosure}` (link = `/go/<slug>?src=mcp`), else `offer: null` |

Caveat: on-chain payouts only. Payouts by bank, card or PayPal are not visible, so totals are a lower bound. This is not financial advice.


## Skill

[`skills/fundedlytics`](skills/fundedlytics) is an agent skill (`SKILL.md` plus small Node and Python scripts) that
calls the REST API and the websocket feed directly, for agents that use skills instead of MCP.

## Development

```bash
npm ci
npm run typecheck && npm run lint && npm test && npm run build
npm run dev              # hosted server from source on :3163 (POST /mcp, GET /healthz)
```

The tests run against an in-process fake of the Fundedlytics API. The calculator endpoints (`check_rules`,
`payout_calendar`, `cost_to_funded`) run on the Fundedlytics API, which is not in this repo; their responses for the
test inputs are recorded in `test/calc-recordings.json`.

## Links

- Docs: https://fundedlytics.com/developers
- MCP docs: https://fundedlytics.com/developers/mcp
- Support: support@fundedlytics.com

## License

MIT
