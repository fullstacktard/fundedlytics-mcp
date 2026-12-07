// Static text served by the MCP server (methodology resource, caveats, subscribe instructions).
import type { Links } from './links.ts';

export const SERVER_DESCRIPTION =
  'Prop-firm payouts verified on-chain, every account with prices and rules, deals the firms publish, launches, firm health, ranked lists, a dated rule-change log and rule calculators.';

/** Tools a free-account key cannot call (Pro keeps wallet search; history caps are enforced by the API). */
export const PRO_ONLY_TOOLS: ReadonlySet<string> = new Set(['search_wallet']);

export const CAVEAT =
  'Fundedlytics counts on-chain payouts only (stablecoin transfers from firm-controlled addresses). ' +
  'Payouts made off-chain (bank wire, card, PayPal, Rise fiat withdrawals) are not visible, so totals are a lower bound. ' +
  'Firms marked verifiable=false have no on-chain numbers. Every figure is a verified on-chain payout. Not financial advice.';

export function methodologyMarkdown(links: Links): string {
  return `# Fundedlytics methodology

Source page: ${links.methodology().url}

## What counts as a payout
- An ERC-20 (or chain-equivalent) stablecoin transfer **from** a firm-controlled source address
  **to** an address that is not another source, treasury, bridge or exchange address of the same firm.
- Each firm's source addresses, chains, tokens and "since" date are listed on its firm page
  (\`/firms/<slug>\`, methodology box) with at least two pieces of independent evidence per address.
- Stablecoins (USDC, USDT, RiseUSD, ...) are counted at $1. Other tokens are excluded.
- Every payout is stored once per (chain, txHash, logIndex) and links to its block-explorer transaction.

## What is not counted
- Off-chain payouts (bank wire, card, PayPal, fiat withdrawals from payout platforms).
- Transfers between a firm's own addresses, to exchanges, or to bridges.
- Firms with no verifiable on-chain payout flow are listed as "not verifiable on-chain" (verifiable=false)
  and have no numbers. We never invent numbers.
- Every figure is a verified on-chain payout, for every firm.

## Freshness
- Backfilled from each source's first payout, then updated incrementally about every 2 minutes.
- \`GET ${links.api}/api/healthz\` reports \`lastIndexedAt\` and \`lagSeconds\`.

## Rules data
- Firm rules come from the firms' official pages; each plan cites its \`source\` URL and every firm has \`checkedAt\`.
- Rule changes are logged with date, field, before/after and source. Checked every 6 hours.

## Caveat
${CAVEAT}
`;
}

export interface SubscribeInput { channel: 'websocket' | 'alerts' | 'webhook' | 'all'; firms?: string[] | undefined; minAmount?: number | undefined }

export function subscribeInstructions(links: Links, input: SubscribeInput) {
  const wsUrl = links.wsUrl();
  const subscribeMessage: Record<string, unknown> = {
    type: 'subscribe',
    channels: ['payouts', 'big_payouts', 'rule_changes', 'firm_status'],
  };
  if (input.firms?.length) subscribeMessage.firms = input.firms;
  if (input.minAmount !== undefined) subscribeMessage.minAmount = input.minAmount;

  const websocket = {
    url: wsUrl,
    auth: 'Send a Fundedlytics API key as the X-API-Key header on the upgrade request (or ?key=<key> where headers are not possible). ' +
      'Free keys (https://fundedlytics.com/developers) connect from anywhere and get the public channels, with payouts sampled at >= $500. ' +
      'Pro keys get every channel, including daily and site_change, and the full payout firehose. Without a key only fundedlytics.com pages can connect.',
    subscribeMessage,
    channels: ['payouts', 'big_payouts', 'rule_changes', 'firm_status', 'daily', 'deals', 'launches', 'site_change'],
    publicChannels: ['payouts', 'big_payouts', 'rule_changes', 'firm_status', 'deals', 'launches'],
    proChannels: ['daily', 'site_change'],
    serverMessages: ['hello', 'subscribed', 'event (FeedEvent)', 'pong', 'error'],
    keepalive: 'Send {"type":"ping"} every 25 s; the server answers {"type":"pong"}.',
    resume: 'Remember the id of the last event you processed and reconnect with {"type":"subscribe", ..., "since":"<last event id>"} to receive what you missed.',
    nodeExample:
      `const ws = new WebSocket('${wsUrl}');\n` +
      `ws.onopen = () => ws.send(JSON.stringify(${JSON.stringify(subscribeMessage)}));\n` +
      `ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.type === 'event') console.log(msg.event); };`,
    docs: links.developers('websockets').url,
  };
  const alerts = {
    howTo: 'Sign in at fundedlytics.com (email magic link), add a delivery channel (email, Telegram, Discord, app push, webhook), ' +
      'then create an alert rule: firms (or all), event kinds, minimum amount, watched wallets, quiet hours, digest (instant/hourly/daily).',
    eventKinds: ['payout', 'big_payout', 'firm_daily', 'rule_change', 'firm_status', 'deal', 'launch'],
    url: links.developers('alerts').url,
    note: 'Alerts need a signed-in account; an AI agent cannot create them on the user\'s behalf through this MCP server.',
  };
  const webhook = {
    howTo: 'Add a "webhook" delivery channel in account settings with your HTTPS URL. Each delivery is a POST with a JSON FeedEvent body, ' +
      'signed with HMAC-SHA256 over "<X-Fundedlytics-Timestamp>.<raw body>" using your webhook secret; the hex digest is sent as ' +
      'X-Fundedlytics-Signature: sha256=<hex>. Reject timestamps older than 5 minutes. See the docs for verification snippets.',
    url: links.developers('alerts').url,
  };
  const rss = links.ruleChangesRss().url;

  const out: Record<string, unknown> = { channel: input.channel };
  if (input.channel === 'websocket' || input.channel === 'all') out.websocket = websocket;
  if (input.channel === 'alerts' || input.channel === 'all') out.alerts = alerts;
  if (input.channel === 'webhook' || input.channel === 'all') out.webhook = webhook;
  out.ruleChangesRss = rss;
  out.onDemandTools = 'Without streaming, these tools answer the same questions when asked: latest_payouts (payouts), rule_changes (rule changes), ' +
    'deals (live deals and codes), launches (new accounts and plans), firm_health (firm status) and find_accounts (what you can buy now).';
  return out;
}
