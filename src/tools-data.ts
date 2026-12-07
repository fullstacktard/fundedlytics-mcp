// MCP tools over the site's accounts, deals, launches, health and ranked lists: find_accounts, deals, launches,
// firm_profile, firm_health, rank_firms. Every successful result carries `sources` (fundedlytics.com URLs).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod';
import { ApiError, type FundedlyticsClient } from './client.ts';
import {
  DEALS_DISCLOSURE, dealResults, findAccounts, MARKETS, type ConditionsSummary, type Deal, type DealResult,
} from './catalog.ts';
import { CAVEAT } from './content.ts';
import { DIRECTORY_DEALS_NOTE } from './directory.ts';
import { healthLine, healthOut, HealthOutSchema } from './health.ts';
import type { Links } from './links.ts';
import { AffiliateSchema, DISCLOSURE, linkLine, OfferSchema, type OfferSource } from './offers.ts';
import type { SiteData } from './site.ts';
import { isHeld, mark, markPlans, planProofs, tally, tallyLine, VERIFY_HINT, verifyShape, withoutHeldChanges } from './verify.ts';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export const DATA_TOOL_NAMES = ['find_accounts', 'deals', 'launches', 'firm_profile', 'firm_health', 'rank_firms'] as const;

type Ok = (shape: z.ZodRawShape, summary: string, raw: Record<string, unknown>) => CallToolResult;
type Fail = (err: unknown, hint?: { firm?: string }) => CallToolResult;

export interface DataToolDeps {
  client: FundedlyticsClient;
  site: SiteData;
  links: Links;
  offers: OfferSource;
  ok: Ok;
  fail: Fail;
  annotations: ToolAnnotations;
  now?: () => number;
  /** Directory-safe output: deals carry the firm-published note instead of the affiliate disclosure. */
  directory?: boolean;
}

const slug = z.string().min(1).max(64).regex(/^[A-Za-z0-9-]+$/, 'firm slug: letters, digits and dashes')
  .describe('Firm slug as returned by list_firms, e.g. "tradeify"');
const sources = z.array(z.object({ label: z.string(), url: z.string() })).describe('fundedlytics.com pages (and API URLs) that back this answer; cite them');
const market = z.enum(MARKETS);
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const norm = (s: string) => s.trim().toLowerCase();
const nullable = <T extends z.ZodTypeAny>(t: T) => t.nullable();

// ---------- output shapes ----------

const LossType = z.enum(['balance', 'equity', 'none', 'other']).nullable();
const MaxType = z.enum(['static', 'trailing', 'eod-trailing', 'other']).nullable();

const AccountOut = z.object({
  firm: z.string().describe('Firm slug'), firmName: z.string(), plan: z.string(), size: z.number().describe('Account size, USD'),
  listPrice: z.number().nullable().describe('List price in USD from the firm\'s own page, no code applied'),
  monthly: z.boolean().describe('The list price is billed every month until passed'),
  deal: nullable(z.object({
    price: z.number().describe('List price minus the deal\'s stated percentage'), pctOff: z.number(), upTo: z.boolean().describe('The firm says "up to": the figure is a top rate'),
    code: z.string().nullable(), title: z.string(), appliesTo: z.string(), end: z.string().nullable(), source: z.string(), lastChecked: z.string(), ...verifyShape,
  })).describe('Active firm deal whose own wording covers this account (same rule as cost_to_funded), or null'),
  effectivePrice: z.number().nullable().describe('deal.price when a deal covers the account, else listPrice'),
  pricePer1kSize: z.number().nullable().describe('List price per $1,000 of account size'),
  pricePer1kMaxLoss: z.number().nullable().describe('List price per $1,000 of max loss (the /accounts "Per $1K" column)'),
  steps: z.number().describe('0 = instant funding'), targetsPct: z.array(z.number()).describe('Profit target per step, %'),
  dailyLossPct: z.number().nullable(), dailyLossType: LossType, maxLossPct: z.number().nullable(), maxLossType: MaxType, maxLossUsd: z.number().nullable(),
  splitPct: z.number().nullable(), payoutCadence: z.string().nullable(), firstPayoutDays: z.number().nullable(), minDays: z.number().nullable(), consistencyPct: z.number().nullable(),
  markets: z.array(market).describe('Markets the firm offers (firm level)'), platforms: z.array(z.string()).nullable().describe('Platforms the firm offers (firm level), null when not recorded'),
  source: z.string().describe('Official firm page the account was read from'), lastChecked: z.string().describe('Day the account was read (YYYY-MM-DD)'),
  page: z.string().nullable().describe('The firm\'s rules page on fundedlytics.com'),
  ...verifyShape,
});

const DealOut = z.object({
  id: z.string(), firm: z.string(), firmName: z.string(), title: z.string(),
  ours: z.boolean().describe('true = a Fundedlytics affiliate code; false = published by the firm itself'),
  source: z.enum(['firm', 'affiliate']), kind: z.string(),
  discountPct: z.number().nullable().describe('Stated percentage; null when no figure was stated'),
  upTo: z.boolean(), code: z.string().nullable(), appliesTo: z.string().nullable(),
  start: z.string().nullable(), end: z.string().nullable(), endingSoon: z.boolean().describe('Ends within 72 hours'),
  sourceUrl: z.string().nullable().describe('Where the firm published the deal'), sourceKind: z.string().nullable(),
  firstSeen: z.string().nullable(), lastChecked: z.string().nullable(), seenInFirmEmail: z.string().nullable(),
  markets: z.array(market), firmDisclosure: z.string().nullable().describe('Disclosure the firm requires beside its code; show it'),
  link: z.string().describe('Link to the firm\'s site'),
  ...verifyShape,
});

const LaunchOut = z.object({
  id: z.string(), firm: z.string(), firmName: z.string(), title: z.string(), kind: z.string(),
  sizes: z.array(z.number()), priceMin: z.number().nullable(), priceMax: z.number().nullable(),
  targetPct: z.number().nullable(), maxLossPct: z.number().nullable(), dailyLossPct: z.number().nullable(), splitPct: z.number().nullable(),
  summary: z.string(), date: z.string(), source: z.string(), origin: z.string(), isNew: z.boolean(), market: z.string().nullable(),
});

const ListEntryOut = z.object({
  rank: z.number().describe('Position in the full list (before the market filter)'), slug: z.string(), name: z.string(), markets: z.array(market),
  score: z.number().optional().describe('best: score out of 100'),
  parts: z.object({ paid: z.number(), traders: z.number(), checks: z.number(), pnl: z.number(), speed: z.number(), stability: z.number() }).optional(),
  verdict: z.string().optional(), paid30d: z.number().nullable().optional(),
  account: z.object({
    plan: z.string(), size: z.number(), listPrice: z.number().nullable(), monthly: z.boolean(), steps: z.number(),
    maxLossPct: z.number().nullable(), maxLossType: MaxType, splitPct: z.number().nullable(), firstPayoutDays: z.number().nullable(),
    payoutCadence: z.string().nullable(), source: z.string(), lastChecked: z.string(), qualifyingAccounts: z.number(), ...verifyShape,
  }).optional().describe('Account lists: the firm\'s account that ranks it'),
  affiliate: AffiliateSchema,
});

export const dataOutputs = {
  find_accounts: {
    total: z.number().describe('Accounts matching the filters'), count: z.number(), sort: z.string(), accounts: z.array(AccountOut),
    affiliates: z.record(z.string(), AffiliateSchema).describe('Firm link and affiliate code, if any, per firm in the results (API-key connections); never affects the order'),
    notes: z.array(z.string()), missing: z.array(z.string()).describe('Parts that could not be loaded'), sources,
  },
  deals: { total: z.number(), count: z.number(), deals: z.array(DealOut), disclosure: z.string(), missing: z.array(z.string()), sources },
  launches: { since: z.string(), count: z.number(), launches: z.array(LaunchOut), note: z.string(), sources },
  firm_profile: {
    slug: z.string(), name: z.string(), category: z.string().nullable(), verifiable: z.boolean().nullable(),
    stats: nullable(z.object({
      paid7d: z.number(), paid30d: z.number(), paidAll: z.number(), payouts30d: z.number(), wallets30d: z.number(),
      median30d: z.number().nullable(), largest30d: z.number().nullable(), trend7dPct: z.number().nullable(), since: z.string().nullable(), lastPayoutAt: z.string().nullable(),
    })).describe('On-chain payout stats (null when the firm is not verifiable or has no stats)'),
    rules: nullable(z.object({
      plans: z.number(), sizes: z.array(z.number()), priceMin: z.number().nullable(), priceMax: z.number().nullable(), steps: z.array(z.number()),
      drawdownTypes: z.array(z.string()), maxSplitPct: z.number().nullable(), payoutCadences: z.array(z.string()),
      checkedAt: z.string(), changes: z.number(), lastChange: z.object({ date: z.string(), summary: z.string(), source: z.string() }).nullable(),
      checks: z.object({ verified: z.number(), unverified: z.number(), held: z.number() }).describe('Plans per check status; held plans are left out of the price, split and type figures'),
    })).describe('Summary of the firm\'s plans; call rules for every plan'),
    health: HealthOutSchema.nullable(),
    deals: z.array(DealOut),
    offer: OfferSchema, affiliate: AffiliateSchema,
    links: z.object({ firmPage: z.string(), rulesPage: z.string(), healthPage: z.string(), dealsPage: z.string(), website: z.string().describe('Link to the firm\'s own site') }),
    lastChecked: z.object({ lastPayoutAt: z.string().nullable(), rules: z.string().nullable(), health: z.string().nullable() }),
    missing: z.array(z.string()), caveat: z.string(), sources,
  },
  firm_health: { firm: z.object({ slug: z.string(), name: z.string() }), health: HealthOutSchema, sources },
  rank_firms: {
    kind: z.enum(['best', 'cheapest', 'instant_funding', 'static_drawdown']), market: market.nullable(), title: z.string(),
    basis: z.string().describe('What the ranking is based on (the page\'s own wording)'),
    total: z.number().describe('Firms in the list after the market filter'), count: z.number(), firms: z.array(ListEntryOut),
    notRanked: z.array(z.object({ slug: z.string(), name: z.string(), reason: z.string().nullable() })).optional().describe('best: firms without enough data to rank'),
    held: z.number().optional().describe('Account lists: firms left out because the account that ranks them is held for re-check'),
    generatedAt: z.string(), sources,
  },
} satisfies Record<(typeof DATA_TOOL_NAMES)[number], z.ZodRawShape>;

// ---------- helpers ----------

async function settle<T>(p: Promise<T>, what: string, missing: string[]): Promise<T | null> {
  try { return await p; } catch (e) {
    if (e instanceof ApiError) { missing.push(`${what}: ${e.code}`); return null; }
    throw e;
  }
}

const LIST_KIND = { cheapest: 'cheapest', instant_funding: 'instant-funding', static_drawdown: 'static-drawdown' } as const;

// ---------- registration ----------

export function registerDataTools(registerTool: McpServer['registerTool'], d: DataToolDeps): void {
  const { client, site, links, offers, ok, fail, annotations } = d;
  const now = d.now ?? Date.now;
  const withLink = (r: DealResult) => ({ ...r, link: offers.affiliate(r.firm).url });

  registerTool('find_accounts', {
    title: 'Find prop-firm accounts to buy',
    description: 'Searches every account (plan and size) Fundedlytics lists across all prop firms, the same table as fundedlytics.com/accounts. ' +
      'Filter by market, account size range, maximum price, steps (instant, 1, 2, 3), drawdown type, minimum profit split, platform, firm, and ' +
      'whether an active deal covers the account. Sort by list price, effective price after a deal, price per $1,000 of account size or per $1,000 of max loss. ' +
      'Each account has the list price from the firm\'s own page, the deal price and code when a live firm deal\'s wording covers it, steps, targets, daily and ' +
      'max loss with drawdown type, split, the official source URL and the day it was read. Market and platform are firm-level.' + VERIFY_HINT,
    inputSchema: {
      market: market.optional().describe('Only firms that offer this market'),
      minSize: z.number().positive().max(10_000_000).optional().describe('Minimum account size, USD'),
      maxSize: z.number().positive().max(10_000_000).optional().describe('Maximum account size, USD'),
      maxPrice: z.number().positive().max(100_000).optional().describe('Maximum effective price, USD (the deal price when a deal covers the account, else the list price)'),
      steps: z.enum(['instant', '1', '2', '3']).optional().describe('instant = no evaluation; 1, 2 or 3 evaluation steps'),
      drawdown: z.enum(['static', 'trailing', 'eod-trailing']).optional().describe('Max loss type: static, trailing (intraday) or eod-trailing (end of day)'),
      minSplitPct: z.number().min(1).max(100).optional().describe('Minimum profit split, %'),
      platform: z.string().min(2).max(40).optional().describe('Only firms offering this platform, e.g. "MT5", "Tradovate", "NinjaTrader" (case-insensitive)'),
      firm: slug.optional().describe('Only this firm'),
      hasDeal: z.boolean().optional().describe('true = only accounts an active firm deal covers'),
      sort: z.enum(['price', 'effective_price', 'price_per_1k_size', 'price_per_1k_max_loss']).optional().describe('Sort order, cheapest first (default price)'),
      limit: z.number().int().min(1).max(50).optional().describe('Accounts to return, 1-50 (default 20)'),
    },
    outputSchema: dataOutputs.find_accounts,
    annotations,
  }, async (q) => {
    if (q.minSize !== undefined && q.maxSize !== undefined && q.minSize > q.maxSize) return fail(new ApiError('bad_request', 'minSize is larger than maxSize.', { url: '' }));
    const missing: string[] = [];
    try {
      const [rows, deals, conds] = await Promise.all([
        site.accounts(),
        settle(client.deals({ status: 'active', limit: 200 }), 'deals', missing),
        settle(client.conditions(), 'conditions (markets and platforms fall back to the firm category; platform filter unavailable)', missing),
      ]);
      if (q.platform && !conds) return fail(new ApiError('unavailable', 'Platform data is unavailable right now; retry without the platform filter.', { url: '' }));
      const firm = q.firm ? norm(q.firm) : undefined;
      const { total, results } = findAccounts(rows, deals ?? [], conds ?? [], { ...q, firm, minSplit: q.minSplitPct }, links.site);
      if (firm && !rows.some((r) => r.slug === firm)) return fail(new ApiError('not_found', `No accounts listed for "${firm}". Call list_firms for slugs.`, { url: '' }), { firm });
      const affiliates: Record<string, z.infer<typeof AffiliateSchema>> = {};
      for (const r of results) affiliates[r.firm] ??= offers.affiliate(r.firm);
      const sort = q.sort ?? 'price';
      const top = results[0];
      const head = top
        ? `Cheapest by ${sort.replace(/_/g, ' ')}: ${top.firmName} ${top.plan} at ${top.verified === 'held' ? 'a price held for re-check' : top.listPrice === null ? 'no listed price' : money(top.listPrice)}${top.monthly && top.listPrice !== null ? '/month' : ''}` +
          `${top.deal ? ` (${top.deal.upTo ? 'up to ' : ''}${top.deal.pctOff}% off: ${money(top.deal.price)})` : ''}, read ${top.lastChecked}, ${top.verified}.`
        : 'No account matches these filters.';
      return ok(dataOutputs.find_accounts, `${total} account(s) match; showing ${results.length}. ${head}${tallyLine(results)}`, {
        total, count: results.length, sort, accounts: results, affiliates,
        notes: [
          'List prices are read from each firm\'s own pages on the day shown; taxes, platform and data fees are not included.',
          'A deal price applies the firm\'s stated percentage to the list price when the deal\'s own wording covers the account; "up to" deals may give less. Deals apply to evaluation fees only.',
          'Monthly accounts bill again each month until passed.',
        ],
        missing,
        sources: [links.accounts(), links.deals(), ...[...new Set(results.map((r) => r.source))].slice(0, 3).map((u) => ({ label: 'official firm page', url: u }))],
      });
    } catch (e) { return fail(e); }
  });

  registerTool('deals', {
    title: 'Live deals',
    description: 'Active prop-firm deals, the same list as fundedlytics.com/deals: sales, promo codes, free resets and price cuts the firms ' +
      'publish, each with the page it was read from and when it was last checked.' +
      (d.directory ? '' : ' The list also has Fundedlytics affiliate codes (ours=true).') +
      ' Filter by firm, market, minimum stated discount and ending soon (within 72 hours). Ordered by end date, soonest first. ' +
      'Pass on `disclosure` with the deals.' + VERIFY_HINT,
    inputSchema: {
      firm: slug.optional().describe('Only this firm'),
      market: market.optional().describe('Only firms that offer this market'),
      minDiscountPct: z.number().min(1).max(100).optional().describe('Only deals with a stated discount of at least this %'),
      endingSoon: z.boolean().optional().describe('true = only deals that end within 72 hours'),
      limit: z.number().int().min(1).max(100).optional().describe('Deals to return, 1-100 (default 50)'),
    },
    outputSchema: dataOutputs.deals,
    annotations,
  }, async (q) => {
    const firm = q.firm ? norm(q.firm) : undefined;
    const missing: string[] = [];
    try {
      const [deals, conds, firms] = await Promise.all([
        client.deals({ status: 'active', limit: 200, ...(firm ? { firm } : {}) }),
        settle(client.conditions(), 'conditions (markets fall back to the firm category)', missing),
        settle(client.firms(), 'firm names', missing),
      ]);
      const names = new Map((firms ?? []).map((f) => [f.slug, f.name]));
      const { total, results } = dealResults(deals, offers.dealCodes?.() ?? [], names, conds ?? [], { ...q, firm }, now());
      const head = results[0] ? `First to end: ${results[0].firmName}: ${results[0].title}${results[0].end ? ` (ends ${results[0].end})` : ''}.` : 'No live deal matches these filters.';
      const note = d.directory ? DIRECTORY_DEALS_NOTE : DEALS_DISCLOSURE;
      return ok(dataOutputs.deals, `${total} live deal(s); showing ${results.length}. ${head}${tallyLine(results)} ${note}`, {
        total, count: results.length, deals: results.map(withLink), disclosure: d.directory ? DIRECTORY_DEALS_NOTE : `${DEALS_DISCLOSURE} ${DISCLOSURE}`, missing,
        sources: [links.deals(firm), ...(d.directory ? [] : [links.disclosure()]), links.apiEndpoint('/api/deals', 'Deals API')],
      });
    } catch (e) { return fail(e, firm ? { firm } : undefined); }
  });

  registerTool('launches', {
    title: 'New accounts and launches',
    description: 'Recent prop-firm launches, the same feed as fundedlytics.com/new-accounts: new plans, challenge types, account sizes, platforms and ' +
      'instant-funding products, from firm announcements, rule changes on watched pages and new plans seen on firm pages (not yet reviewed). ' +
      'Each has the date, sizes and prices when stated, key rules, a one-line summary and its source. Newest first. ' +
      'There is no feed of newly listed firms or site changes here.',
    inputSchema: {
      firm: slug.optional().describe('Only this firm'),
      market: z.enum(['crypto', 'futures', 'forex', 'multi']).optional().describe('Only firms of this category'),
      kind: z.enum(['plan', 'size', 'platform', 'instant', 'feature']).optional().describe('Only this kind of launch'),
      sinceDays: z.number().int().min(1).max(365).optional().describe('Only launches dated in the last N days (default 30)'),
      limit: z.number().int().min(1).max(100).optional().describe('Launches to return, 1-100 (default 20)'),
    },
    outputSchema: dataOutputs.launches,
    annotations,
  }, async (q) => {
    const firm = q.firm ? norm(q.firm) : undefined;
    const since = new Date(now() - (q.sinceDays ?? 30) * 86_400_000).toISOString().slice(0, 10);
    try {
      const list = await client.launches({ since, limit: q.limit ?? 20, ...(firm ? { firm } : {}), ...(q.market ? { asset: q.market } : {}), ...(q.kind ? { kind: q.kind } : {}) });
      const launches = list.map((l) => ({
        id: l.id, firm: l.firm, firmName: l.name, title: l.title, kind: l.kind, sizes: l.sizes, priceMin: l.priceMin, priceMax: l.priceMax,
        targetPct: l.targetPct, maxLossPct: l.maxLossPct, dailyLossPct: l.dailyLossPct, splitPct: l.splitPct, summary: l.summary, date: l.date,
        source: l.source, origin: l.origin, isNew: l.isNew, market: l.assetClass,
      }));
      const head = launches[0] ? `Newest: ${launches[0].date} ${launches[0].firmName}: ${launches[0].title}.` : 'No launches in range.';
      return ok(dataOutputs.launches, `${launches.length} launch(es) since ${since}. ${head}`, {
        since, count: launches.length, launches,
        note: 'origin "watcher" with sourceKind site means the plan was seen on the firm\'s page and its rules are not reviewed yet. Firms newly added to Fundedlytics and site changes are not in this feed.',
        sources: [links.launches(), links.apiEndpoint('/api/launches', 'Launches API'), ...[...new Set(launches.map((l) => l.source))].slice(0, 3).map((u) => ({ label: 'official source', url: u }))],
      });
    } catch (e) { return fail(e, firm ? { firm } : undefined); }
  });

  registerTool('firm_profile', {
    title: 'Firm profile',
    description: 'The one-call overview of one prop firm; use it first for a general question about a firm. It has on-chain payout stats (paid 7d/30d/all, ' +
      'payouts, wallets, median and largest, trend, last payout), a summary of its plans (sizes, prices, steps, drawdown types, split, payout cadence, last ' +
      'rule change), its health (warning signs, payout pace, rule changes), its live deals, and links (fundedlytics.com firm, rules, health and deals pages, ' +
      'and the firm\'s site), with when each part was last checked. Parts that cannot be loaded are listed in `missing`. For full detail use firm_stats ' +
      '(payout statistics only), rules (every plan), firm_health or deals.' + VERIFY_HINT,
    inputSchema: { firm: slug },
    outputSchema: dataOutputs.firm_profile,
    annotations,
  }, async ({ firm }) => {
    const s = norm(firm);
    const missing: string[] = [];
    try {
      const [detail, rules, deals, health, conds, rows] = await Promise.all([
        settle(client.firm(s), 'stats', missing), settle(client.firmRules(s), 'rules', missing),
        settle(client.deals({ status: 'active', firm: s, limit: 50 }), 'deals', missing), settle(client.firmHealth(s), 'health', missing),
        settle(client.conditions(), 'conditions', []),
        settle(site.accounts(), 'plan checks (plans shown as unverified)', missing),
      ]);
      if (!detail && !rules) return fail(new ApiError('not_found', 'x', { url: '' }), { firm: s });
      const name = detail?.name ?? rules?.name ?? s;
      // Held plans are left out of every figure below (price range, split, drawdown types, cadences).
      const plans = markPlans(rules?.plans ?? [], planProofs(rows, s));
      const shown = plans.filter((p) => p.verified !== 'held');
      const prices = shown.map((p) => p.priceUsd).filter((p): p is number => p !== null);
      const splits = shown.map((p) => p.profitSplitPct).filter((p): p is number => p !== null);
      const checks = tally(plans);
      const lastChange = withoutHeldChanges(rules?.changes ?? [], plans).sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
      const h = health ? healthOut(health) : null;
      const { results } = dealResults((deals ?? []) as Deal[], offers.dealCodes?.() ?? [], new Map([[s, name]]), (conds ?? []) as ConditionsSummary[], { firm: s, limit: 20 }, now());
      const affiliate = offers.affiliate(s, detail?.affiliate ?? rules?.affiliate);
      const offer = offers.offer(s);
      const stats = detail && detail.verifiable ? {
        paid7d: detail.paid7d, paid30d: detail.paid30d, paidAll: detail.paidAll, payouts30d: detail.payouts30d, wallets30d: detail.wallets30d,
        median30d: detail.median30d, largest30d: detail.largest30d, trend7dPct: detail.trend7dPct, since: detail.since, lastPayoutAt: detail.lastPayoutAt,
      } : null;
      const parts = [
        stats ? `${money(stats.paid30d)} paid on-chain in 30d (${stats.payouts30d} payouts to ${stats.wallets30d} wallets), last payout ${stats.lastPayoutAt ?? 'n/a'}` : detail ? 'not verifiable on-chain, no payout numbers' : null,
        rules ? `${rules.plans.length} plan(s)${prices.length ? ` from ${money(Math.min(...prices))}` : ''}, rules read ${rules.checkedAt} ` +
          `(${checks.verified} verified, ${checks.unverified} unverified${checks.held ? `, ${checks.held} held for re-check` : ''})` : null,
        h ? (h.flags.length ? `${h.flags.length} warning sign(s)` : 'no warning signs') : null,
        results.length ? `${results.length} live deal(s)` : null,
      ].filter(Boolean);
      return ok(dataOutputs.firm_profile, `${name}: ${parts.join('; ')}.${linkLine(name, affiliate, offer)}`, {
        slug: s, name, category: detail?.category ?? null, verifiable: detail?.verifiable ?? null, stats,
        rules: rules ? {
          plans: rules.plans.length, sizes: [...new Set(rules.plans.map((p) => p.accountSize))].sort((a, b) => a - b),
          priceMin: prices.length ? Math.min(...prices) : null, priceMax: prices.length ? Math.max(...prices) : null,
          steps: [...new Set(rules.plans.map((p) => p.steps))].sort(), drawdownTypes: [...new Set(shown.map((p) => p.maxLossType).filter((x): x is NonNullable<typeof x> => x !== null))],
          maxSplitPct: splits.length ? Math.max(...splits) : null, payoutCadences: [...new Set(shown.map((p) => p.payoutCadence).filter((x): x is string => !!x))].slice(0, 6),
          checkedAt: rules.checkedAt, changes: rules.changes.length, lastChange: lastChange ? { date: lastChange.date, summary: lastChange.summary, source: lastChange.source } : null,
          checks,
        } : null,
        health: h, deals: results.map(withLink), offer, affiliate,
        links: { firmPage: links.firm(s).url, rulesPage: links.rules(s).url, healthPage: links.health(s).url, dealsPage: links.deals(s).url, website: affiliate.url },
        lastChecked: { lastPayoutAt: detail?.lastPayoutAt ?? null, rules: rules?.checkedAt ?? null, health: h?.computedAt ?? null },
        missing, caveat: CAVEAT,
        sources: [links.firm(s, name), links.rules(s, name), links.health(s, name), links.deals(s)],
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('firm_health', {
    title: 'Is this firm OK?',
    description: 'Health of one prop firm, as on its fundedlytics.com Health tab: warning signs (quiet: no payout for over twice its usual gap; slowdown: ' +
      'payouts in the last 7 days 40% or more below its 4-week average; adverse rule changes: 2+ changes worse for traders in 90 days), payout pace ' +
      '(last payout, hours since, usual gap, last 7 days against the baseline), rule changes in 30 and 90 days by impact, and where shown its treasury ' +
      '(payout wallet or Rise balance, 30 and 90 day change, funding style). Based on on-chain payouts only; not financial advice.',
    inputSchema: { firm: slug },
    outputSchema: dataOutputs.firm_health,
    annotations,
  }, async ({ firm }) => {
    const s = norm(firm);
    try {
      const h = await client.firmHealth(s);
      const out = healthOut(h);
      return ok(dataOutputs.firm_health, healthLine(h.name, out), {
        firm: { slug: h.slug, name: h.name }, health: out,
        sources: [links.health(h.slug, h.name), { label: 'Health method', url: `${links.methodology().url}#firm-health` }, links.apiEndpoint(`/api/firms/${h.slug}/health`, 'Firm health API')],
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 503) return fail(new ApiError('unavailable', 'Firm health is being computed, retry in a minute.', { url: '', status: 503 }));
      return fail(e, { firm: s });
    }
  });

  registerTool('rank_firms', {
    title: 'Rank prop firms',
    description: 'Ranks firms by the Fundedlytics score or a chosen basis: best (/best-prop-firms: one score out of 100 from verified on-chain payouts, ' +
      'traders paid, payout checks, trader P&L, payout speed and rule stability), cheapest (each firm\'s lowest list price), instant_funding (each firm\'s ' +
      'cheapest account with no evaluation) or static_drawdown (each firm\'s cheapest account with a static max loss). Optional market filter (firm level). ' +
      '`basis` says what the ranking is based on; quote it. Use it for ranked lists; list_firms is the full unranked directory and firm_profile covers one firm.' + VERIFY_HINT,
    inputSchema: {
      kind: z.enum(['best', 'cheapest', 'instant_funding', 'static_drawdown']).describe('Which list'),
      market: market.optional().describe('Only firms that offer this market'),
      limit: z.number().int().min(1).max(50).optional().describe('Firms to return, 1-50 (default 10)'),
    },
    outputSchema: dataOutputs.rank_firms,
    annotations,
  }, async ({ kind, market: m, limit }) => {
    const n = limit ?? 10;
    try {
      const data = await site.lists();
      if (kind === 'best') {
        const b = data.best;
        if (!b) return fail(new ApiError('unavailable', 'The ranking is being computed, retry shortly.', { url: '' }));
        const ranked = b.ranked.filter((r) => !m || r.markets.includes(m));
        const firms = ranked.slice(0, n).map((r) => ({
          rank: r.rank, slug: r.slug, name: r.name, markets: r.markets, score: r.score, parts: r.parts, verdict: r.verdictText, paid30d: r.paid30d, affiliate: offers.affiliate(r.slug),
        }));
        const notRanked = b.unranked.filter((r) => !m || r.markets.includes(m)).slice(0, 100).map((r) => ({ slug: r.slug, name: r.name, reason: r.reason }));
        return ok(dataOutputs.rank_firms, `Best prop firms${m ? ` (${m})` : ''} by the Fundedlytics score: ${firms.slice(0, 3).map((f) => `${f.name} ${f.score}`).join(', ') || 'none'}. ${ranked.length} ranked, ${notRanked.length} not ranked.`, {
          kind, market: m ?? null, title: 'Best prop firms', basis: b.basis, total: ranked.length, count: firms.length, firms, notRanked, generatedAt: data.generatedAt,
          sources: [links.sitePage(b.path, 'Best prop firms'), { label: 'Score method', url: links.methodology().url }],
        });
      }
      const list = data.lists.find((l) => l.kind === LIST_KIND[kind]);
      if (!list) return fail(new ApiError('unavailable', 'This list is unavailable right now, retry shortly.', { url: '' }));
      // A held row's position comes from the held value itself, so the firm is left out (counted in `held`).
      const inMarket = list.entries.filter((e) => !m || e.markets.includes(m));
      const entries = inMarket.filter((e) => !isHeld(e.row.verify));
      const held = inMarket.length - entries.length;
      const firms = entries.slice(0, n).map((e) => ({
        rank: e.rank, slug: e.row.slug, name: e.row.firm, markets: e.markets, paid30d: e.row.paid30d,
        account: {
          plan: e.row.plan, size: e.row.size, listPrice: e.row.price, monthly: e.row.monthly, steps: e.row.steps, maxLossPct: e.row.max, maxLossType: e.row.maxType,
          splitPct: e.row.split, firstPayoutDays: e.row.first, payoutCadence: e.row.cadence, source: e.row.source, lastChecked: e.row.checked, qualifyingAccounts: e.count,
          ...mark(e.row.verify),
        },
        affiliate: offers.affiliate(e.row.slug),
      }));
      const top = firms.slice(0, 3).map((f) => `${f.name} (${f.account.plan}, ${f.account.listPrice === null ? 'no price' : money(f.account.listPrice)}${f.account.monthly ? '/month' : ''})`).join(', ');
      return ok(dataOutputs.rank_firms, `${list.title}${m ? ` (${m})` : ''}: ${top || 'none'}. ${entries.length} firm(s) qualify. List prices, no codes applied.` +
        `${tallyLine(firms.map((f) => f.account))}${held ? ` ${held} firm(s) left out: value held for re-check.` : ''}`, {
        kind, market: m ?? null, title: list.title, basis: `${list.basis} ${list.sortNote}`, total: entries.length, count: firms.length, firms, ...(held ? { held } : {}), generatedAt: data.generatedAt,
        sources: [links.sitePage(list.path, list.title), links.accounts()],
      });
    } catch (e) { return fail(e); }
  });
}
