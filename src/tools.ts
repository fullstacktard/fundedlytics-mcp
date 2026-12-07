// MCP tools for Fundedlytics. Every successful result carries `sources` (fundedlytics.com URLs).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod';
import { ApiError, type FundedlyticsClient } from './client.ts';
import { CAVEAT, subscribeInstructions } from './content.ts';
import { stripData, stripShape, stripText } from './directory.ts';
import type { Links } from './links.ts';
import { AffiliateSchema, linkLine, NO_OFFERS, OfferSchema, offerLine, type OfferSource } from './offers.ts';
import type { FirmOutLinks } from './links-out.ts';
import type { SiteData } from './site.ts';
import type { AccountRow } from './catalog.ts';
import { DATA_TOOL_NAMES, registerDataTools } from './tools-data.ts';
import { MORE_TOOL_NAMES, registerMoreTools } from './tools-more.ts';
import {
  CheckRulesResultSchema, CostToFundedResultSchema, DailyPointSchema, FirmDetailSchema, FirmRulesSchema, FirmStatsSchema, PayoutCalendarResultSchema,
  PayoutSchema, PlanCalendarSchema, PlanCostSchema, RulePlanSchema, RuleChangeSchema, SourceLinkSchema,
  type CostToFundedResult, type FirmDetail, type FirmRules, type PayoutCalendarResult, type SourceLink,
} from './schemas.ts';
import { HELD_NOTE, isHeld, mark, markPlans, planProofs, tallyLine, VERIFY_HINT, verifyShape, withoutHeldChanges, withoutHeldLog, type RowVerify } from './verify.ts';

export interface ToolContext {
  client: FundedlyticsClient; links: Links; site: SiteData; offers?: OfferSource;
  /** Routes firm URLs in results through /go?src=mcp (unset = unchanged). */
  firmLinks?: FirmOutLinks;
  /** Directory-safe output (directory.ts): affiliate fields dropped from results and output schemas, how_to_subscribe not listed. */
  directory?: boolean;
}

/** Tools not listed on directory connections (OAuth, keyless): how_to_subscribe explains API-key products. */
export const DIRECTORY_HIDDEN_TOOLS: ReadonlySet<string> = new Set(['how_to_subscribe']);

// Every tool only reads Fundedlytics' own data (closed domain): read-only, not destructive, not open-world.
export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const slug = z.string().min(1).max(64).regex(/^[A-Za-z0-9-]+$/, 'firm slug: letters, digits and dashes')
  .describe('Firm slug as returned by list_firms, e.g. "tradeify"');
const sources = z.array(SourceLinkSchema).describe('fundedlytics.com pages (and API URLs) that back this answer; cite them');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/, 'ISO date or timestamp');
const wallet = z.string().min(20).max(100).regex(/^[A-Za-z0-9]+$/, 'wallet address (0x... EVM, base58 Solana, T... Tron)');

export const TOOL_NAMES = [
  'list_firms', 'firm_stats', 'firm_payouts', 'firm_daily', 'search_wallet', 'rules',
  'compare_firms', 'rule_changes', 'latest_payouts', 'how_to_subscribe', 'check_rules', 'payout_calendar', 'cost_to_funded',
  ...DATA_TOOL_NAMES,
  ...MORE_TOOL_NAMES,
] as const;

// ---------- output shapes ----------
/** Rules with `verified` on every plan (held plans have their figures nulled). */
const FirmRulesOut = FirmRulesSchema.extend({ plans: z.array(RulePlanSchema.extend(verifyShape)) });

export const outputs = {
  list_firms: {
    count: z.number(), firms: z.array(FirmStatsSchema),
    offers: z.record(z.string(), OfferSchema.unwrap()).describe('Fundedlytics affiliate codes by firm slug, API-key connections only (firms without one are absent)'),
    caveat: z.string(), sources,
  },
  firm_stats: { firm: FirmDetailSchema, offer: OfferSchema, affiliate: AffiliateSchema, caveat: z.string(), sources },
  firm_payouts: { firm: z.string(), order: z.enum(['recent', 'largest']), count: z.number(), payouts: z.array(PayoutSchema), offer: OfferSchema, affiliate: AffiliateSchema, sources },
  firm_daily: {
    firm: z.string(), days: z.number(), points: z.array(DailyPointSchema),
    totals: z.object({ paid: z.number(), payouts: z.number() }), offer: OfferSchema, affiliate: AffiliateSchema, sources,
  },
  search_wallet: {
    wallet: z.string(), count: z.number(), payouts: z.array(PayoutSchema),
    totals: z.object({ paid: z.number(), payouts: z.number(), firms: z.array(z.string()), firstAt: z.string().nullable(), lastAt: z.string().nullable() }),
    caveat: z.string(), sources,
  },
  rules: { firm: FirmRulesOut, offer: OfferSchema, affiliate: AffiliateSchema, sources },
  compare_firms: {
    firms: z.array(z.object({
      slug: z.string(),
      stats: FirmDetailSchema.nullable(),
      rules: FirmRulesOut.nullable(),
      offer: OfferSchema,
      affiliate: AffiliateSchema,
      missing: z.array(z.string()).describe('parts that could not be loaded, e.g. "rules: not_found"'),
    })),
    caveat: z.string(), sources,
  },
  rule_changes: { firm: z.string().nullable(), since: z.string().nullable(), count: z.number(), changes: z.array(RuleChangeSchema), sources },
  latest_payouts: { count: z.number(), payouts: z.array(PayoutSchema), sources },
  how_to_subscribe: {
    channel: z.enum(['websocket', 'alerts', 'webhook', 'all']),
    websocket: z.record(z.string(), z.unknown()).optional(),
    alerts: z.record(z.string(), z.unknown()).optional(),
    webhook: z.record(z.string(), z.unknown()).optional(),
    ruleChangesRss: z.string(),
    onDemandTools: z.string().describe('Tools that answer the same questions on demand'),
    sources,
  },
  check_rules: { ...CheckRulesResultSchema.shape, verified: verifyShape.verified, checked_at: verifyShape.checked_at, offer: OfferSchema, affiliate: AffiliateSchema, sources },
  payout_calendar: { ...PayoutCalendarResultSchema.shape, plans: z.array(PlanCalendarSchema.extend(verifyShape)), offer: OfferSchema, affiliate: AffiliateSchema, sources },
  cost_to_funded: { ...CostToFundedResultSchema.shape, plans: z.array(PlanCostSchema.extend(verifyShape)), offer: OfferSchema, affiliate: AffiliateSchema, sources },
} satisfies Record<Exclude<(typeof TOOL_NAMES)[number], (typeof DATA_TOOL_NAMES)[number] | (typeof MORE_TOOL_NAMES)[number]>, z.ZodRawShape>;

// ---------- helpers ----------
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

type Ok = (shape: z.ZodRawShape, summary: string, raw: Record<string, unknown>) => CallToolResult;

/** Result builder for one server: firm URLs through /go (outLinks), or affiliate fields dropped (directory). */
function makeOk(outLinks: FirmOutLinks | null, directory: boolean): Ok {
  return (shape, summary, raw) => {
    const data = directory ? stripData(raw) : outLinks ? outLinks.rewrite(raw) : raw;
    return result(directory ? stripShape(shape) : shape, directory ? stripText(summary) : summary, data);
  };
}

function result(shape: z.ZodRawShape, summary: string, data: Record<string, unknown>): CallToolResult {
  const parsed = z.object(shape).safeParse(data);
  if (!parsed.success) {
    return fail(new ApiError('bad_response', `Fundedlytics API returned data in an unexpected shape: ${z.prettifyError(parsed.error).slice(0, 600)}`, { url: '' }));
  }
  const links = (data.sources as SourceLink[]).map((s) => `- ${s.label}: ${s.url}`).join('\n');
  return {
    content: [{ type: 'text', text: `${summary}\n\nSources:\n${links}\n\n${JSON.stringify(data)}` }],
    structuredContent: data,
  };
}

export function fail(err: unknown, hint?: { firm?: string; wallet?: string }): CallToolResult {
  let text: string;
  if (err instanceof ApiError) {
    let msg = err.message;
    if (err.code === 'not_found' && hint?.firm) msg = `Unknown firm "${hint.firm}" (or no data for it). Call list_firms to get valid slugs.`;
    else if (err.code === 'not_found' && hint?.wallet) msg = `No payouts found for wallet ${hint.wallet}.`;
    text = JSON.stringify({ error: { code: err.code, message: msg, status: err.status, retryAfterSeconds: err.retryAfterSeconds } });
  } else {
    text = JSON.stringify({ error: { code: 'internal_error', message: err instanceof Error ? err.message : String(err) } });
  }
  return { content: [{ type: 'text', text }], isError: true };
}

const norm = (s: string) => s.trim().toLowerCase();

// ---------- held plans in the calculators ----------
type CalendarPlan = PayoutCalendarResult['plans'][number];
type CostPlan = CostToFundedResult['plans'][number];

/** Payout calendar of a held plan: no dates and no cadence figures. */
function holdCalendar(p: CalendarPlan): CalendarPlan {
  return {
    ...p, plan: { ...p.plan, priceUsd: null },
    cadence: { kind: 'not-recorded', every: null, unit: null, minCalendarDays: null, first: null, text: null, firstPayoutDays: null },
    dates: [], repeats: null, conditions: [], ruleText: HELD_NOTE, lastChanged: null, lastChangedNote: HELD_NOTE,
  };
}

/** Cost to funded of a held plan: every USD figure withheld. */
function holdCost(p: CostPlan): CostPlan {
  return {
    ...p, plan: { ...p.plan, priceUsd: null },
    evaluationFee: { listUsd: null, usd: null, basis: HELD_NOTE }, retry: { usd: null, basis: HELD_NOTE }, activationFee: { ...p.activationFee, usd: null },
    deal: null, scenarios: p.scenarios.map((x) => ({ ...x, costUsd: null, costWithDealUsd: null })),
    range: { lowUsd: null, highUsd: null, withDealLowUsd: null, withDealHighUsd: null }, costFor90PctUsd: null, luck: { ...p.luck, p10CostUsd: null, p90CostUsd: null },
    ruleText: HELD_NOTE, lastChanged: null, lastChangedNote: HELD_NOTE,
  };
}

/** A cost plan whose deal is held: the deal and the with-deal figures are dropped. */
function dropHeldDeal(p: CostPlan): CostPlan {
  if (!p.deal) return p;
  return {
    ...p, deal: null, dealsSkipped: [...p.dealsSkipped, `${p.deal.id}: held for re-check`],
    scenarios: p.scenarios.map((x) => ({ ...x, costWithDealUsd: null })), range: { ...p.range, withDealLowUsd: null, withDealHighUsd: null },
  };
}

/** Result-level text that names a withheld deal (assumptions, source labels) left out. */
function withoutDealText<T extends { assumptions: string[]; sources: SourceLink[] }>(r: T, titles: readonly string[]): T {
  if (!titles.length) return r;
  const named = (s: string) => titles.some((t) => s.includes(t));
  return { ...r, assumptions: r.assumptions.filter((a) => !named(a)), sources: r.sources.filter((x) => !named(x.label)) };
}

const dedupe = (list: SourceLink[]) => list.filter((x, i) => list.findIndex((y) => y.url === x.url) === i);

// Shared inputs of the calculators.
const planInput = z.string().min(1).max(120).optional()
  .describe('Plan name as in the rules tool, e.g. "50K Trading Combine (Standard)"; partial names match. Omit to match by accountSize');
const sizeInput = z.number().positive().max(10_000_000).optional().describe('Account size in USD, e.g. 50000');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'YYYY-MM-DD');
const normWallet = (w: string) => (/^0x[0-9a-fA-F]{40}$/.test(w.trim()) ? w.trim().toLowerCase() : w.trim());

// ---------- registration ----------
export function registerTools(server: McpServer, ctx: ToolContext): void {
  const directory = ctx.directory === true;
  // Directory connections: output schemas without the affiliate fields, and how_to_subscribe not listed.
  const rawRegister = server.registerTool.bind(server) as (n: string, c: unknown, f: unknown) => unknown;
  const registerTool = ((name: string, rawConfig: { title?: string; annotations?: ToolAnnotations; outputSchema?: z.ZodRawShape }, cb: unknown) => {
    // Directories (Claude, ChatGPT) read the display name from annotations.title.
    const config = rawConfig.title && rawConfig.annotations && !rawConfig.annotations.title
      ? { ...rawConfig, annotations: { ...rawConfig.annotations, title: rawConfig.title } }
      : rawConfig;
    if (!directory) return rawRegister(name, config, cb);
    if (DIRECTORY_HIDDEN_TOOLS.has(name)) return undefined;
    return rawRegister(name, config.outputSchema ? { ...config, outputSchema: stripShape(config.outputSchema) } : config, cb);
  }) as McpServer['registerTool'];
  const { client, links } = ctx;
  const ok = makeOk(ctx.firmLinks ?? null, directory);
  const offers = ctx.offers ?? NO_OFFERS;
  /** Firm object with our own affiliate object (src=mcp) in place of the API's (src=api). */
  const tag = <T extends { slug: string }>(f: T): T => ({ ...f, affiliate: offers.affiliate(f.slug, (f as { affiliate?: unknown }).affiliate) });
  /** Plan proofs of one firm (/accounts rows); empty when the site data is unavailable (plans then show as unverified). */
  const accountRows = async (): Promise<AccountRow[] | null> => {
    try { return await ctx.site.accounts(); } catch (e) { if (e instanceof ApiError) return null; throw e; }
  };
  const proofsOf = async (s: string): Promise<Map<string, RowVerify>> => planProofs(await accountRows(), s);

  registerTool('list_firms', {
    title: 'List prop firms',
    description: 'The full directory of prop firms Fundedlytics tracks, with on-chain payout stats per firm (USD paid and payout counts for 7d/30d/all-time, ' +
      'unique wallets, median and largest 30d payout, 7d trend, last payout time), filtered and sorted by a chosen field. Use it to find firm slugs ' +
      'for the other tools. It is not a ranking: use rank_firms for ranked lists and firm_profile for one firm. Firms with verifiable=false have no on-chain numbers.',
    inputSchema: {
      category: z.enum(['crypto', 'futures', 'forex', 'multi']).optional().describe('Only firms of this category'),
      verifiableOnly: z.boolean().optional().describe('Only firms whose payouts are verifiable on-chain'),
      sortBy: z.enum(['paid30d', 'paid7d', 'paidAll', 'payouts30d', 'trend7dPct', 'name']).optional().describe('Sort order (default paid30d, descending)'),
    },
    outputSchema: outputs.list_firms,
    annotations: READ_ONLY,
  }, async ({ category, verifiableOnly, sortBy }) => {
    try {
      let firms = await client.firms();
      if (category) firms = firms.filter((f) => f.category === category);
      if (verifiableOnly) firms = firms.filter((f) => f.verifiable);
      const key = sortBy ?? 'paid30d';
      firms = [...firms].sort((a, b) => key === 'name' ? a.name.localeCompare(b.name) : (b[key] ?? -Infinity) - (a[key] ?? -Infinity));
      // The summary line always means "top by 30d paid", whatever order the list itself is in.
      const top = [...firms].filter((f) => f.verifiable).sort((a, b) => b.paid30d - a.paid30d).slice(0, 3).map((f) => `${f.name} ${money(f.paid30d)}`).join(', ');
      const offerMap: Record<string, NonNullable<ReturnType<OfferSource['offer']>>> = {};
      for (const f of firms) { const o = offers.offer(f.slug); if (o) offerMap[f.slug] = o; }
      firms = firms.map(tag);
      const codes = Object.keys(offerMap).length;
      const linkNote = directory ? '' : ` Each firm's \`affiliate.url\` is its Fundedlytics link (affiliate link where the firm has a programme).${codes ? ` ${codes} firm(s) have a Fundedlytics affiliate code (see offers).` : ''}`;
      return ok(outputs.list_firms, `${firms.length} firms. Top by 30d paid: ${top || 'n/a'}.${linkNote}`, {
        count: firms.length, firms, offers: offerMap, caveat: CAVEAT,
        sources: [links.home(), links.methodology(), links.apiEndpoint('/api/firms', 'Firms API')],
      });
    } catch (e) { return fail(e); }
  });

  registerTool('firm_stats', {
    title: 'Firm payout stats',
    description: 'Payout statistics only, for one prop firm: on-chain totals (7d/30d/all), payout counts, unique wallets, median and largest payout, ' +
      '7d trend, payout size distribution, repeat-payee rate, USD paid per weekday, and the exact source addresses, chains and tokens counted (methodology). ' +
      'For a general overview of a firm (stats, plans, health and deals together) use firm_profile.',
    inputSchema: { firm: slug },
    outputSchema: outputs.firm_stats,
    annotations: READ_ONLY,
  }, async ({ firm }) => {
    const s = norm(firm);
    try {
      const d = await client.firm(s);
      const summary = d.verifiable
        ? `${d.name}: ${money(d.paid30d)} paid on-chain in 30d (${d.payouts30d} payouts to ${d.wallets30d} wallets), ${money(d.paidAll)} since ${d.since ?? 'n/a'}. Last payout ${d.lastPayoutAt ?? 'n/a'}.`
        : `${d.name} is listed but not verifiable on-chain; no payout numbers are published for it.`;
      const offer = offers.offer(d.slug);
      const firmT = tag(d);
      return ok(outputs.firm_stats, summary + linkLine(d.name, firmT.affiliate!, offer), {
        firm: firmT, offer, affiliate: firmT.affiliate, caveat: CAVEAT,
        sources: [links.firm(d.slug, d.name), links.methodology(), links.apiEndpoint(`/api/firms/${d.slug}`, 'Firm API')],
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('firm_payouts', {
    title: 'Firm payouts',
    description: 'Individual on-chain payouts of one prop firm, most recent or largest first. Each payout has time, recipient wallet, token, USD amount ' +
      'and a block-explorer link to the transaction (proof). Use "before" (ISO time) to page back through recent payouts.',
    inputSchema: {
      firm: slug,
      order: z.enum(['recent', 'largest']).optional().describe('recent (default) or largest'),
      limit: z.number().int().min(1).max(100).optional().describe('Number of payouts, 1-100 (default 20)'),
      before: isoDate.optional().describe('Only payouts before this ISO timestamp (paging, order=recent)'),
    },
    outputSchema: outputs.firm_payouts,
    annotations: READ_ONLY,
  }, async ({ firm, order, limit, before }) => {
    const s = norm(firm);
    const o = order ?? 'recent';
    try {
      const payouts = await client.firmPayouts(s, { order: o, limit: limit ?? 20, ...(before ? { before } : {}) });
      const head = payouts[0] ? `${o === 'largest' ? 'Largest' : 'Latest'}: ${money(payouts[0].amount)} ${payouts[0].token} on ${payouts[0].at}.` : 'No payouts.';
      const offer = offers.offer(s);
      return ok(outputs.firm_payouts, `${payouts.length} ${o} payouts for ${s}. ${head}${offerLine(s, offer)}`, {
        firm: s, order: o, count: payouts.length, payouts, offer, affiliate: offers.affiliate(s),
        sources: [links.firm(s), links.apiEndpoint(`/api/firms/${s}/payouts?order=${o}`, 'Payouts API'), ...payouts.slice(0, 3).map((p) => ({ label: `tx ${p.txHash.slice(0, 10)}…`, url: p.explorerUrl }))],
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('firm_daily', {
    title: 'Firm daily payouts',
    description: 'Daily time series (UTC days) of USD paid, payout count and unique wallets for one prop firm, for trend questions like ' +
      '"is <firm> still paying" or "how did payouts change this month".',
    inputSchema: { firm: slug, days: z.number().int().min(1).max(365).optional().describe('How many days back, 1-365 (default 30)') },
    outputSchema: outputs.firm_daily,
    annotations: READ_ONLY,
  }, async ({ firm, days }) => {
    const s = norm(firm);
    const n = days ?? 30;
    try {
      const points = await client.firmDaily(s, n);
      const totals = { paid: Math.round(points.reduce((a, p) => a + p.paid, 0) * 100) / 100, payouts: points.reduce((a, p) => a + p.payouts, 0) };
      const offer = offers.offer(s);
      return ok(outputs.firm_daily, `${s}: ${money(totals.paid)} over ${totals.payouts} payouts in the last ${n} days (${points.length} data points).${offerLine(s, offer)}`, {
        firm: s, days: n, points, totals, offer, affiliate: offers.affiliate(s),
        sources: [links.firm(s), links.apiEndpoint(`/api/firms/${s}/daily?days=${n}`, 'Daily API')],
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('search_wallet', {
    title: 'Payouts to a wallet',
    description: 'All on-chain prop-firm payouts Fundedlytics has recorded to one wallet address, across all firms, with totals per wallet. ' +
      'Useful to check a trader\'s payout claim ("did firm X really pay 0xabc...?"). Only on-chain payouts appear. Available on the Pro plan only; on other plans it returns an error that says so.',
    inputSchema: {
      wallet: wallet.describe('Recipient wallet address, e.g. 0x1234... (EVM addresses are case-insensitive)'),
      limit: z.number().int().min(1).max(500).optional().describe('Max payouts to return, 1-500 (default 100)'),
    },
    outputSchema: outputs.search_wallet,
    annotations: READ_ONLY,
  }, async ({ wallet: w, limit }) => {
    const addr = normWallet(w);
    try {
      const payouts = await client.walletPayouts(addr, { limit: limit ?? 100 });
      const paid = Math.round(payouts.reduce((a, p) => a + p.amount, 0) * 100) / 100;
      const firms = [...new Set(payouts.map((p) => p.firm))];
      const times = payouts.map((p) => p.at).sort();
      const totals = { paid, payouts: payouts.length, firms, firstAt: times[0] ?? null, lastAt: times.at(-1) ?? null };
      const summary = payouts.length
        ? `${addr} received ${payouts.length} payouts totalling ${money(paid)} from ${firms.join(', ')} (${totals.firstAt} to ${totals.lastAt}).`
        : `No on-chain payouts recorded to ${addr}. Off-chain payouts are not visible to Fundedlytics.`;
      return ok(outputs.search_wallet, summary, {
        wallet: addr, count: payouts.length, payouts, totals, caveat: CAVEAT,
        sources: [
          ...firms.map((f) => links.firm(f)),
          links.wallet(addr),
          links.apiEndpoint(`/api/wallets/${addr}/payouts`, 'Wallet payouts API'),
          ...payouts.slice(0, 3).map((p) => ({ label: `tx ${p.txHash.slice(0, 10)}…`, url: p.explorerUrl })),
        ],
      });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_found') {
        return ok(outputs.search_wallet, `No on-chain payouts recorded to ${addr}. Off-chain payouts are not visible to Fundedlytics.`, {
          wallet: addr, count: 0, payouts: [], totals: { paid: 0, payouts: 0, firms: [], firstAt: null, lastAt: null }, caveat: CAVEAT,
          sources: [links.methodology()],
        });
      }
      return fail(e, { wallet: addr });
    }
  });

  registerTool('rules', {
    title: 'Firm rules',
    description: 'Current trading rules of one prop firm from its official pages: every plan with account size, price, steps, profit targets, ' +
      'daily loss and max loss (with type: balance/equity, static/trailing/EOD-trailing), minimum days, consistency rule, profit split, ' +
      'payout cadence and days to first payout, plus the dated change log. Each plan cites its official source URL and the data has checkedAt.' + VERIFY_HINT,
    inputSchema: {
      firm: slug,
      accountSize: z.number().positive().optional().describe('Only plans with this account size in USD, e.g. 50000'),
    },
    outputSchema: outputs.rules,
    annotations: READ_ONLY,
  }, async ({ firm, accountSize }) => {
    const s = norm(firm);
    try {
      const [r, proofs] = await Promise.all([client.firmRules(s), proofsOf(s)]);
      const plans = markPlans(accountSize ? r.plans.filter((p) => p.accountSize === accountSize) : r.plans, proofs);
      const data = tag({ ...r, plans, changes: withoutHeldChanges(r.changes, markPlans(r.plans, proofs)) });
      const offer = offers.offer(r.slug);
      return ok(outputs.rules, `${r.name}: ${plans.length} plan(s)${accountSize ? ` at ${money(accountSize)}` : ''}, ${data.changes.length} logged change(s), read ${r.checkedAt}.${tallyLine(plans)}${linkLine(r.name, data.affiliate!, offer)}`, {
        firm: data, offer, affiliate: data.affiliate,
        sources: [links.rules(r.slug, r.name), links.ruleChanges(r.slug), ...[...new Set(plans.map((p) => p.source))].slice(0, 3).map((u) => ({ label: `${r.name} official page`, url: u }))],
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('compare_firms', {
    title: 'Compare firms',
    description: 'Compare 2-4 prop firms side by side: on-chain payout stats (paid 7d/30d/all, counts, median/largest, trend, repeat-payee rate) ' +
      'and their rules (plans, drawdown, daily loss, split, cadence, price). Missing parts are listed instead of failing the whole comparison. ' +
      'For one firm use firm_profile; for a ranked list use rank_firms.' + VERIFY_HINT,
    inputSchema: { firms: z.array(slug).min(2).max(4).describe('2-4 firm slugs, e.g. ["tradeify","phidias"]') },
    outputSchema: outputs.compare_firms,
    annotations: READ_ONLY,
  }, async ({ firms }) => {
    const slugs = [...new Set(firms.map(norm))];
    if (slugs.length < 2) return fail(new ApiError('bad_request', 'Give at least two different firm slugs.', { url: '' }));
    try {
      const allRows = accountRows();
      const rows = await Promise.all(slugs.map(async (s) => {
        const [stats, rules, proofs] = await Promise.allSettled([client.firm(s), client.firmRules(s), allRows.then((x) => planProofs(x, s))]);
        const missing: string[] = [];
        const pick = <T,>(r: PromiseSettledResult<T>, what: string): T | null => {
          if (r.status === 'fulfilled') return r.value;
          const reason = r.reason as unknown;
          if (reason instanceof ApiError && reason.code === 'not_found') { missing.push(`${what}: not_found`); return null; }
          throw reason;
        };
        const st = pick<FirmDetail>(stats, 'stats');
        const ru = pick<FirmRules>(rules, 'rules');
        const affiliate = offers.affiliate(s, st?.affiliate ?? ru?.affiliate);
        const plans = ru ? markPlans(ru.plans, proofs.status === 'fulfilled' ? proofs.value : new Map()) : [];
        return { slug: s, stats: st ? { ...st, affiliate } : null, rules: ru ? { ...ru, plans, changes: withoutHeldChanges(ru.changes, plans), affiliate } : null, offer: offers.offer(s), affiliate, missing };
      }));
      if (rows.every((r) => !r.stats && !r.rules)) return fail(new ApiError('not_found', 'None of these firms exist. Call list_firms for valid slugs.', { url: '' }));
      const line = rows.map((r) => r.stats ? `${r.stats.name} ${money(r.stats.paid30d)}/30d` : `${r.slug} (no stats)`).join(' vs ');
      const codes = rows.filter((r) => r.offer).map((r) => offerLine(r.stats?.name ?? r.slug, r.offer)).join('');
      const [a, b] = slugs as [string, string];
      return ok(outputs.compare_firms, `Comparison: ${line}.${codes}`, {
        firms: rows, caveat: CAVEAT,
        sources: [links.compare(a, b), ...slugs.map((s) => links.firm(s)), ...slugs.map((s) => links.rules(s))],
      });
    } catch (e) { return fail(e); }
  });

  registerTool('rule_changes', {
    title: 'Rule-change log',
    description: 'Dated log of prop-firm rule changes (field, before, after, summary, official source), newest first. Filter by firm and/or ' +
      'only changes since a date. Use for "did <firm> change its rules", "what changed this month". Entries for a plan whose values are held for re-check are left out.',
    inputSchema: {
      firm: slug.optional().describe('Only this firm'),
      since: isoDate.optional().describe('Only changes on/after this ISO date, e.g. 2026-11-01'),
      limit: z.number().int().min(1).max(100).optional().describe('Max changes, 1-100 (default 50)'),
    },
    outputSchema: outputs.rule_changes,
    annotations: READ_ONLY,
  }, async ({ firm, since, limit }) => {
    const f = firm ? norm(firm) : undefined;
    try {
      const [all, rows] = await Promise.all([client.ruleChanges({ ...(f ? { firm: f } : {}), ...(since ? { since } : {}), limit: limit ?? 50 }), accountRows()]);
      // The "after" text of a held plan's entry is the held value itself (same matching as rules and compare_firms).
      const changes = withoutHeldLog(all, rows);
      const head = changes[0] ? `Latest: ${changes[0].date} ${changes[0].firm}: ${changes[0].summary}` : 'No changes in range.';
      return ok(outputs.rule_changes, `${changes.length} rule change(s)${f ? ` for ${f}` : ''}${since ? ` since ${since}` : ''}. ${head}`, {
        firm: f ?? null, since: since ?? null, count: changes.length, changes,
        sources: [links.ruleChanges(f), links.ruleChangesRss(), ...[...new Set(changes.map((c) => c.source))].slice(0, 3).map((u) => ({ label: 'official source', url: u }))],
      });
    } catch (e) { return fail(e, f ? { firm: f } : undefined); }
  });

  registerTool('latest_payouts', {
    title: 'Latest payouts (all firms)',
    description: 'The most recent on-chain prop-firm payouts across all firms, newest first, with explorer links. Optional client-side filters ' +
      'for firm and minimum USD amount.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe('Payouts to return, 1-100 (default 20)'),
      firm: slug.optional().describe('Only this firm'),
      minAmount: z.number().nonnegative().optional().describe('Only payouts of at least this many USD'),
    },
    outputSchema: outputs.latest_payouts,
    annotations: READ_ONLY,
  }, async ({ limit, firm, minAmount }) => {
    const n = limit ?? 20;
    const f = firm ? norm(firm) : undefined;
    try {
      const filtered = Boolean(f) || minAmount !== undefined;
      let payouts = await client.latestPayouts(filtered ? 100 : n);
      if (f) payouts = payouts.filter((p) => p.firm === f);
      if (minAmount !== undefined) payouts = payouts.filter((p) => p.amount >= minAmount);
      payouts = payouts.slice(0, n);
      const head = payouts[0] ? `Newest: ${money(payouts[0].amount)} from ${payouts[0].firm} at ${payouts[0].at}.` : 'No matching payouts in the latest 100.';
      return ok(outputs.latest_payouts, `${payouts.length} latest payouts. ${head}`, {
        count: payouts.length, payouts,
        sources: [f ? links.firm(f) : links.home(), links.apiEndpoint('/api/payouts/latest', 'Latest payouts API')],
      });
    } catch (e) { return fail(e); }
  });

  registerTool('check_rules', {
    title: 'Would this break the rules?',
    description: 'Checks trades or daily P&L against one firm plan\'s published rules: daily loss, max drawdown (static, intraday trailing or ' +
      'end-of-day trailing, with lock levels), consistency (best day share), minimum trading days, profit target progress, max position size, ' +
      'news, weekend and overnight holding. Each rule comes back as pass, warn, breach, in_progress, not_applicable or not_recorded (not in our ' +
      'data, never guessed), with how close (amount and %), whether a breach ends the account, the rule text, its official source and the last ' +
      'dated change. Send either trades (time, pnl, optional symbol, size, openTime, duringNews) or days (date, pnl, optional intraday low/high). ' +
      'Get firm slugs from list_firms and plan names from rules. A plan whose rule values are held for re-check returns an error instead of a verdict.' + VERIFY_HINT,
    inputSchema: {
      firm: slug,
      plan: planInput,
      accountSize: sizeInput,
      phase: z.enum(['challenge', 'funded']).optional().describe('challenge (default; evaluation) or funded'),
      step: z.number().int().min(1).max(3).optional().describe('Evaluation step for multi-step plans (default 1)'),
      startingBalance: z.number().positive().optional().describe('Balance before the first trade/day given (default: the account size)'),
      highWaterMark: z.number().positive().optional().describe('Highest balance so far, for trailing drawdown (default: max of start and account size)'),
      warnAtPct: z.number().min(1).max(100).optional().describe('Warn once this % of a limit is used (default 80)'),
      trades: z.array(z.object({
        time: isoDate.describe('Close time, ISO (trading day = its UTC date)'),
        pnl: z.number().describe('Realised P&L in USD (negative = loss)'),
        symbol: z.string().max(40).optional().describe('e.g. ES, MNQ, EURUSD, BTCUSD (M-prefixed futures count as micros)'),
        size: z.number().nonnegative().optional().describe('Lots or contracts'),
        openTime: isoDate.optional().describe('Open time, ISO: enables overlap, weekend and overnight checks'),
        duringNews: z.boolean().optional().describe('true if taken around a news release (we have no calendar)'),
      })).max(2000).optional().describe('Trades, in any order. Use this or days'),
      days: z.array(z.object({
        date: day,
        pnl: z.number().describe('Closed P&L of the day in USD'),
        low: z.number().max(0).optional().describe('Lowest running P&L during the day (<= 0), if known'),
        high: z.number().min(0).optional().describe('Highest running P&L during the day (>= 0), if known'),
      })).max(400).optional().describe('Daily P&L, one entry per trading day. Use this or trades'),
    },
    outputSchema: outputs.check_rules,
    annotations: READ_ONLY,
  }, async (args) => {
    const s = norm(args.firm);
    try {
      const [r, proofs] = await Promise.all([client.checkRules({ ...args, firm: s }), proofsOf(s)]);
      const v = proofs.get(r.plan.name);
      // Every limit in a verdict comes from the plan's values: a held plan gets no verdict at all.
      if (isHeld(v)) {
        return fail(new ApiError('unavailable', `${r.firm.name} ${r.plan.name}: rule values are held for re-check (two reads of the firm's page disagreed), so no verdict is given. Check the rules on the firm's page: ${r.plan.source}`, { url: '' }));
      }
      const m = mark(v);
      const offer = offers.offer(r.firm.slug);
      return ok(outputs.check_rules, `${r.summary} Rule values ${m.verified}.`, {
        ...r, verified: m.verified, ...(m.checked_at ? { checked_at: m.checked_at } : {}), offer, affiliate: offers.affiliate(r.firm.slug),
        sources: dedupe([links.rules(r.firm.slug, r.firm.name), ...r.sources, links.ruleChanges(r.firm.slug), links.apiEndpoint('/api/tools/check-rules', 'Rule checker API')]),
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('payout_calendar', {
    title: 'Next payout dates',
    description: 'Next eligible payout dates for a firm\'s plans from its published payout rules (first-payout delay, cycle such as every 14 days, ' +
      'every 5 winning days, weekly or on demand, and profit or minimum-day conditions), given the account start date or the last payout date. ' +
      'Each date says which rule it depends on; trading-day cycles skip weekends (crypto firms count every day) and assume every counted day ' +
      'qualifies (earliest possible). Omit plan and accountSize for every plan of the firm.' + VERIFY_HINT,
    inputSchema: {
      firm: slug,
      plan: planInput,
      accountSize: sizeInput,
      startDate: day.optional().describe('Account start / funded date, YYYY-MM-DD (counted as trading day 1)'),
      lastPayoutDate: day.optional().describe('Date of the last payout, YYYY-MM-DD (takes precedence over startDate)'),
      qualifyingDaysDone: z.number().int().min(0).max(365).optional().describe('Qualifying days already done in the current cycle'),
      count: z.number().int().min(1).max(12).optional().describe('How many upcoming dates per plan, 1-12 (default 3)'),
    },
    outputSchema: outputs.payout_calendar,
    annotations: READ_ONLY,
  }, async ({ firm, plan, accountSize, startDate, lastPayoutDate, qualifyingDaysDone, count }) => {
    const s = norm(firm);
    if (!startDate && !lastPayoutDate) return fail(new ApiError('bad_request', 'Give startDate (account start) or lastPayoutDate.', { url: '' }));
    try {
      const [raw, proofs] = await Promise.all([client.payoutCalendar({ firm: s, plan, accountSize, startDate, lastPayoutDate, qualifyingDaysDone, count }), proofsOf(s)]);
      const plans = raw.plans.map((p) => {
        const v = proofs.get(p.plan.name);
        return { ...(isHeld(v) ? holdCalendar(p) : p), ...mark(v) };
      });
      const r = { ...raw, plans };
      const first = r.plans[0];
      const head = r.plans.length === 1 && first
        ? first.verified === 'held' ? `${r.firm.name} ${first.plan.name}: payout rules held for re-check, no dates given; see the firm's page.`
          : first.dates[0] ? `${r.firm.name} ${first.plan.name}: next payout ${first.dates[0].status === 'eligible_now' ? 'eligible now' : `on ${first.dates[0].date}`}${first.dates.length > 1 ? `, then ${first.dates.slice(1).map((d) => d.date).join(', ')}` : ''}. Rule: ${first.dates[0].basis}.${first.repeats ? ` After that: ${first.repeats}.` : ''}`
          : `${r.firm.name} ${first.plan.name}: no date can be given (${first.cadence.kind === 'condition' ? 'payouts depend on a profit goal' : 'cycle not recorded'}).`
        : `${r.firm.name}: payout dates for ${r.plans.length} plans.`;
      const offer = offers.offer(r.firm.slug);
      return ok(outputs.payout_calendar, head + tallyLine(plans) + offerLine(r.firm.name, offer), {
        ...r, offer, affiliate: offers.affiliate(r.firm.slug),
        sources: dedupe([links.rules(r.firm.slug, r.firm.name), ...r.sources, links.apiEndpoint('/api/tools/payout-calendar', 'Payout calendar API')]),
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('cost_to_funded', {
    title: 'Cost to get funded',
    description: 'Expected cost to reach a funded account on a firm plan: evaluation fee (one-time or monthly), retry or reset cost, activation ' +
      'fee, an active deal from the deals feed when its wording covers the plan, and a pass rate. The pass rate is an input: without one a ' +
      'clearly labelled generic default (10%, range 5% to 20%) is used, never a made-up firm figure; a rate the firm publishes is used with its ' +
      'source. Returns expected attempts (1 / pass rate), expected cost, an optimistic-pessimistic range and the cost for a 90% chance.' + VERIFY_HINT,
    inputSchema: {
      firm: slug,
      plan: planInput,
      accountSize: sizeInput,
      passRatePct: z.number().min(0.1).max(100).optional().describe('Your chance to pass one attempt, in % (default: labelled 10% assumption)'),
      passRateLowPct: z.number().min(0.1).max(100).optional().describe('Pessimistic pass rate for the range, in %'),
      passRateHighPct: z.number().min(0.1).max(100).optional().describe('Optimistic pass rate for the range, in %'),
      monthsPerAttempt: z.number().min(0.1).max(24).optional().describe('Monthly-billed evaluations: months each attempt takes (default 1)'),
      retryCostUsd: z.number().min(0).max(100_000).optional().describe('Override the cost of each retry (reset price) in USD'),
      applyDeal: z.boolean().optional().describe('Apply an active firm deal from the deals feed when it covers the plan (default true)'),
    },
    outputSchema: outputs.cost_to_funded,
    annotations: READ_ONLY,
  }, async ({ firm, ...q }) => {
    const s = norm(firm);
    try {
      const [raw, proofs, deals] = await Promise.all([
        client.costToFunded({ firm: s, ...q, applyDeal: q.applyDeal === undefined ? undefined : String(q.applyDeal) }),
        proofsOf(s),
        client.deals({ status: 'active', firm: s, limit: 50 }).catch((err: unknown) => { if (err instanceof ApiError) return []; throw err; }),
      ]);
      const held = deals.filter((d) => isHeld(d.verify));
      const heldDeals = new Set(held.map((d) => d.id));
      const heldTitles = held.map((d) => d.title).filter(Boolean);
      const dropped: string[] = [];
      const plans = raw.plans.map((pl) => {
        const v = proofs.get(pl.plan.name);
        const base = isHeld(v) ? holdCost(pl) : pl.deal && heldDeals.has(pl.deal.id) ? dropHeldDeal(pl) : pl;
        if (pl.deal && !base.deal) dropped.push(pl.deal.title);
        // A held deal's wording carries the held figure: it is named by id only.
        const dealsSkipped = base.dealsSkipped.filter((x) => !heldTitles.some((t) => x.includes(t)));
        return { ...base, dealsSkipped, ...mark(v) };
      });
      // Text naming a held deal, or a deal dropped from every plan, is left out; a deal still applied keeps its text.
      const r = withoutDealText({ ...raw, plans }, [...new Set([...heldTitles, ...dropped])].filter((t) => !plans.some((x) => x.deal?.title === t)));
      const p = r.plans[0];
      const e = p?.scenarios.find((x) => x.name === 'expected');
      const head = r.plans.length === 1 && p && e
        ? p.verified === 'held' ? `${r.firm.name} ${p.plan.name}: price held for re-check, no cost estimate; see the firm's page.`
        : e.costUsd === null ? `${r.firm.name} ${p.plan.name}: price not recorded, no cost estimate.`
          : `${r.firm.name} ${p.plan.name}: expected ${money(e.costUsd)} to get funded at a ${e.passRatePct}% pass rate (${e.expectedAttempts} attempts expected), ` +
            (p.range.lowUsd !== p.range.highUsd ? `range ${money(p.range.lowUsd ?? 0)} to ${money(p.range.highUsd ?? 0)} across pass rates ${p.passRate.highPct}% to ${p.passRate.lowPct}%, ` : '') +
            `${money(p.luck.p10CostUsd ?? 0)} to ${money(p.luck.p90CostUsd ?? 0)} with luck (${p.luck.p10Attempts} to ${p.luck.p90Attempts} attempts, 10% to 90% chance)` +
            `${e.costWithDealUsd !== null && p.deal ? `; ${money(e.costWithDealUsd)} expected with "${p.deal.title}"` : ''}. ` +
            `${p.passRate.origin === 'default' ? 'The pass rate is a generic assumption, not firm data.' : p.passRate.label}`
        : `${r.firm.name}: cost to funded for ${r.plans.length} plans.`;
      const offer = offers.offer(r.firm.slug);
      return ok(outputs.cost_to_funded, head + tallyLine(plans) + offerLine(r.firm.name, offer), {
        ...r, offer, affiliate: offers.affiliate(r.firm.slug),
        sources: dedupe([links.rules(r.firm.slug, r.firm.name), ...r.sources, links.apiEndpoint('/api/tools/cost-to-funded', 'Cost to funded API')]),
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('how_to_subscribe', {
    title: 'How to get live updates',
    description: 'Explains how to get live Fundedlytics data: the websocket (wss://fundedlytics.com/ws: channels, free and Pro key access, subscribe message, ' +
      'keepalive, resume with since), account alerts (email/Telegram/Discord/webhook) and HMAC-signed webhooks. Returns a ready-to-send ' +
      'subscribe message for the given firms/minimum amount. This MCP server itself does not stream.',
    inputSchema: {
      channel: z.enum(['websocket', 'alerts', 'webhook', 'all']).optional().describe('Which mechanism to explain (default all)'),
      firms: z.array(slug).max(50).optional().describe('Firms to filter the websocket subscription to'),
      minAmount: z.number().nonnegative().optional().describe('Minimum payout USD for the websocket subscription'),
    },
    outputSchema: outputs.how_to_subscribe,
    annotations: READ_ONLY,
  }, async ({ channel, firms, minAmount }) => {
    const ch = channel ?? 'all';
    const data = subscribeInstructions(links, { channel: ch, firms: firms?.map(norm), minAmount });
    return ok(outputs.how_to_subscribe, `Live updates via ${ch === 'all' ? 'websocket, alerts or webhooks' : ch}. Websocket URL: ${links.wsUrl()}.`, {
      ...data,
      sources: [links.developers('websockets'), links.developers('alerts'), links.developers()],
    });
  });

  registerDataTools(registerTool, { client, site: ctx.site, links, offers, ok, fail, annotations: READ_ONLY, directory });
  registerMoreTools(registerTool, { client, site: ctx.site, links, offers, ok, fail, annotations: READ_ONLY });
}
