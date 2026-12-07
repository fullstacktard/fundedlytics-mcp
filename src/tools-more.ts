// MCP tools over more of the site's own data: payout_speed, top_traders, firm_reviews, execution_costs, market_stats,
// glossary, reports. Every successful result carries `sources` (fundedlytics.com URLs).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod';
import { MARKETS } from './catalog.ts';
import { ApiError, type FundedlyticsClient } from './client.ts';
import type { Links } from './links.ts';
import { AffiliateSchema, type OfferSource } from './offers.ts';
import type { SiteData } from './site.ts';
import { isHeld, mark, tallyLine, VERIFY_HINT, verifyShape } from './verify.ts';

export const MORE_TOOL_NAMES = ['payout_speed', 'top_traders', 'firm_reviews', 'execution_costs', 'market_stats', 'glossary', 'reports'] as const;

export interface MoreToolDeps {
  client: FundedlyticsClient;
  site: SiteData;
  links: Links;
  offers: OfferSource;
  ok: (shape: z.ZodRawShape, summary: string, raw: Record<string, unknown>) => CallToolResult;
  fail: (err: unknown, hint?: { firm?: string }) => CallToolResult;
  annotations: ToolAnnotations;
}

const slug = z.string().min(1).max(64).regex(/^[A-Za-z0-9-]+$/, 'firm slug: letters, digits and dashes')
  .describe('Firm slug as returned by list_firms, e.g. "tradeify"');
const sources = z.array(z.object({ label: z.string(), url: z.string() })).describe('fundedlytics.com pages (and API URLs) that back this answer; cite them');
const market = z.enum(MARKETS);
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const norm = (s: string) => s.trim().toLowerCase();
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const change = (now: number, before: number | null | undefined) => (before && before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);

const PayoutOut = z.object({ wallet: z.string(), amount: z.number(), token: z.string(), at: z.string(), explorerUrl: z.string() });

export const moreOutputs = {
  payout_speed: {
    market: market.nullable(), basis: z.string(), total: z.number(), count: z.number(),
    firms: z.array(z.object({
      rank: z.number(), slug: z.string(), name: z.string(), firstPayoutDays: z.number().nullable().describe('Wait the firm publishes before the first payout request; 0 = no wait'),
      payoutCadence: z.string().nullable().describe('Schedule after the first payout'), plan: z.string(), size: z.number(), listPrice: z.number().nullable(),
      paid30d: z.number().nullable().describe('USD paid on-chain in 30 days; null when not verifiable'), source: z.string(), lastChecked: z.string(), affiliate: AffiliateSchema,
      ...verifyShape,
    })),
    held: z.number().optional().describe('Firms left out because the account that ranks them is held for re-check'),
    note: z.string(), sources,
  },
  top_traders: {
    firm: z.string(), window: z.enum(['7d', '30d', '90d', 'all']),
    traders: z.number().describe('Distinct wallets paid'), payouts: z.number(), paidUsd: z.number(), medianPayoutUsd: z.number().nullable(),
    payoutsPerTrader: z.number().nullable(), paidPerTraderUsd: z.number().nullable(),
    repeatPayees: z.object({
      paid2PlusPct: z.number().nullable(), paid5PlusPct: z.number().nullable(), paid10PlusPct: z.number().nullable(),
      paid2Plus: z.number(), paid5Plus: z.number(), paid10Plus: z.number(),
    }).describe('Share and count of wallets paid 2+, 5+ and 10+ times in the window'),
    top10PctShare: z.number().nullable().describe('% of the dollars that went to the top 10% of wallets'),
    popularityRank: z.number().nullable().describe('Rank by USD paid among firms that paid in the window'), firmsPaying: z.number(),
    largestPayouts: z.array(PayoutOut).describe('Largest single payouts in the window, by wallet (no names)'),
    note: z.string(), sources,
  },
  firm_reviews: {
    count: z.number(),
    ratings: z.array(z.object({
      slug: z.string(), name: z.string(), trustScore: z.number().nullable().describe('Trustpilot TrustScore, 1 to 5'), reviews: z.number().nullable(),
      asOf: z.string().nullable().describe('Day of the reading'), url: z.string().describe('The firm\'s public Trustpilot page'),
    })),
    note: z.string(), sources,
  },
  execution_costs: {
    firm: z.string(), name: z.string(), ...verifyShape,
    platforms: z.object({ value: z.array(z.string()).nullable(), source: z.string().nullable(), checkedOn: z.string().nullable() }),
    executionModel: z.object({ value: z.string().nullable(), source: z.string().nullable(), checkedOn: z.string().nullable() }),
    slippageStatement: z.object({ value: z.string().nullable(), source: z.string().nullable(), checkedOn: z.string().nullable() }),
    publishedCosts: z.array(z.object({
      symbol: z.string(), assetClass: z.string(), spread: z.number().nullable(), spreadUnit: z.string().nullable(), spreadKind: z.string().nullable(),
      commission: z.number().nullable(), commissionUnit: z.string().nullable(), source: z.string().nullable(), checkedOn: z.string().nullable(), note: z.string().nullable(),
    })).describe('Spreads and commissions the firm publishes, per symbol; note says when a figure is an assumption'),
    estimates: z.array(z.object({
      symbol: z.string(), example: z.string(), estBps: z.number().nullable(), costUsd: z.number().nullable(), formula: z.string(), partial: z.boolean(), asOf: z.string(),
    })).describe('Round-trip cost estimate from the published figures; partial = spread or commission not published'),
    selfReportedFills: z.object({
      fills: z.number(), reporters: z.number(), minSample: z.number().describe('Reporters needed before a median shows'),
      overall: z.object({ median: z.number().nullable(), p90: z.number().nullable(), unit: z.string() }),
      byInstrument: z.array(z.object({ label: z.string(), unit: z.string(), fills: z.number(), reporters: z.number(), median: z.number().nullable(), p90: z.number().nullable() })),
      bySession: z.array(z.object({ label: z.string(), unit: z.string(), fills: z.number(), reporters: z.number(), median: z.number().nullable(), p90: z.number().nullable() })),
    }).nullable().describe('Slippage traders reported on fundedlytics.com, null when unavailable'),
    traderReports: z.object({
      total: z.number(), sources: z.number(), byTopic: z.array(z.object({ topic: z.string(), n: z.number() })),
      statedSlippage: z.object({ unit: z.string(), median: z.number(), n: z.number() }).nullable(), negativeShare: z.number().nullable(), updatedAt: z.string().nullable(),
    }).nullable().describe('Public trader posts about execution (counts by topic), null when unavailable'),
    missing: z.array(z.string()), sources,
  },
  market_stats: {
    d30: z.object({
      paidUsd: z.number(), payouts: z.number(), wallets: z.number(), medianPayoutUsd: z.number().nullable(), firmsPaying: z.number(),
      paidChangePct: z.number().nullable().describe('Against the 30 days before'), from: z.string().nullable(), to: z.string(),
    }),
    d7: z.object({ paidUsd: z.number(), payouts: z.number(), wallets: z.number(), firmsPaying: z.number(), paidChangePct: z.number().nullable(), from: z.string().nullable(), to: z.string() }).nullable(),
    largest30d: z.object({ firm: z.string(), amount: z.number(), at: z.string(), explorerUrl: z.string() }).nullable(),
    shareByFirm: z.array(z.object({ slug: z.string(), name: z.string(), market: z.string().nullable(), paidUsd: z.number(), sharePct: z.number().nullable(), paidChangePct: z.number().nullable() })),
    shareByMarket: z.array(z.object({ market: z.string(), paidUsd: z.number(), sharePct: z.number().nullable(), firms: z.number() })),
    asOf: z.string(), caveat: z.string(), sources,
  },
  glossary: {
    query: z.string().nullable(), count: z.number(),
    terms: z.array(z.object({
      slug: z.string(), term: z.string(), aka: z.array(z.string()), short: z.string(), definition: z.string().optional(), url: z.string(),
      related: z.array(z.string()).optional(), lists: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
    })),
    sources,
  },
  reports: {
    count: z.number(), author: z.string(),
    reports: z.array(z.object({ title: z.string(), kind: z.string(), summary: z.string(), published: z.string(), updated: z.string(), url: z.string() })),
    sources,
  },
} satisfies Record<(typeof MORE_TOOL_NAMES)[number], z.ZodRawShape>;

export function registerMoreTools(registerTool: McpServer['registerTool'], d: MoreToolDeps): void {
  const { client, site, links, offers, ok, fail, annotations } = d;
  const url = (path: string) => links.sitePage(path, path).url;

  registerTool('payout_speed', {
    title: 'Fastest payout prop firms',
    description: 'Prop firms ranked by how soon a funded account may ask for its first payout, the fastest-payout-prop-firms list: the first-payout wait ' +
      'each firm publishes (0 = no wait), then more paid on-chain in 30 days, then cheaper, with the payout schedule after that. One row per firm. ' +
      'These are the firms\' own rules, not measured processing times: Fundedlytics does not measure request-to-payment time.' + VERIFY_HINT,
    inputSchema: {
      market: market.optional().describe('Only firms that offer this market'),
      limit: z.number().int().min(1).max(50).optional().describe('Firms to return, 1-50 (default 10)'),
    },
    outputSchema: moreOutputs.payout_speed,
    annotations,
  }, async ({ market: m, limit }) => {
    try {
      const data = await site.lists();
      const list = data.lists.find((l) => l.kind === 'fastest-payout');
      if (!list) return fail(new ApiError('unavailable', 'The fastest payout list is unavailable right now, retry shortly.', { url: '' }));
      // A held row's position comes from the held value itself, so the firm is left out (counted in `held`).
      const inMarket = list.entries.filter((e) => !m || e.markets.includes(m));
      const entries = inMarket.filter((e) => !isHeld(e.row.verify));
      const held = inMarket.length - entries.length;
      const firms = entries.slice(0, limit ?? 10).map((e) => ({
        rank: e.rank, slug: e.row.slug, name: e.row.firm, firstPayoutDays: e.row.first, payoutCadence: e.row.cadence, plan: e.row.plan, size: e.row.size,
        listPrice: e.row.price, paid30d: e.row.paid30d, source: e.row.source, lastChecked: e.row.checked, affiliate: offers.affiliate(e.row.slug), ...mark(e.row.verify),
      }));
      const head = firms.slice(0, 3).map((f) => `${f.name} (${f.firstPayoutDays === 0 ? 'no wait' : `${f.firstPayoutDays} days`})`).join(', ');
      return ok(moreOutputs.payout_speed, `Fastest first payout${m ? ` (${m})` : ''}: ${head || 'none'}. ${entries.length} firm(s) publish a first-payout wait.` +
        `${tallyLine(firms)}${held ? ` ${held} firm(s) left out: value held for re-check.` : ''}`, {
        market: m ?? null, basis: `${list.basis} ${list.sortNote}`, total: entries.length, count: firms.length, firms, ...(held ? { held } : {}),
        note: 'The wait is when a request is allowed under the firm\'s rules; payout conditions and processing time still apply. For firms that pay on-chain, firm_health shows when payouts actually went out.',
        sources: [links.sitePage(list.path, list.title), links.accounts()],
      });
    } catch (e) { return fail(e); }
  });

  registerTool('top_traders', {
    title: 'Repeat payees and largest payouts',
    description: 'The Traders tab of a firm on fundedlytics.com for one window (7d, 30d, 90d or all): wallets paid, payouts and USD per trader, the share ' +
      'of wallets paid 2+, 5+ and 10+ times, the share of dollars that went to the top 10% of wallets, the firm\'s rank by USD paid, and its largest single ' +
      'payouts by wallet with explorer links. Wallet addresses only, never names. On-chain payouts only.',
    inputSchema: { firm: slug, window: z.enum(['7d', '30d', '90d', 'all']).optional().describe('Window (default 30d)') },
    outputSchema: moreOutputs.top_traders,
    annotations,
  }, async ({ firm, window }) => {
    const s = norm(firm);
    const w = window ?? '30d';
    try {
      const data = await site.traders(s);
      const win = data.windows.find((x) => x.window === w);
      const f = win?.firm;
      if (!win || !f) return fail(new ApiError('not_found', `${s} has no on-chain payouts in the ${w} window.`, { url: '' }));
      const r = f.repeat;
      const out = {
        firm: s, window: w, traders: f.wallets, payouts: f.payouts, paidUsd: f.paid, medianPayoutUsd: f.median,
        payoutsPerTrader: f.wallets ? Math.round((f.payouts / f.wallets) * 10) / 10 : null, paidPerTraderUsd: f.wallets ? Math.round(f.paid / f.wallets) : null,
        repeatPayees: { paid2PlusPct: pct(r.paid2, r.wallets), paid5PlusPct: pct(r.paid5, r.wallets), paid10PlusPct: pct(r.paid10, r.wallets), paid2Plus: r.paid2, paid5Plus: r.paid5, paid10Plus: r.paid10 },
        top10PctShare: f.top10 === null ? null : Math.round(f.top10 * 1000) / 10,
        popularityRank: win.rank, firmsPaying: win.firmsPaying,
        largestPayouts: f.largest.map((p) => ({ wallet: p.to, amount: p.amount, token: p.token, at: p.at, explorerUrl: p.explorerUrl })),
        note: f.wallets < 50 ? 'Fewer than 50 traders in this window: shares are noisy.' : 'Totals per wallet (biggest earners) are not published; the largest single payouts are.',
      };
      return ok(moreOutputs.top_traders, `${s}, ${w}: ${f.wallets} traders paid ${money(f.paid)}; ${out.repeatPayees.paid2PlusPct ?? 'n/a'}% were paid 2+ times` +
        `${out.top10PctShare !== null ? `, top 10% of wallets got ${out.top10PctShare}% of the dollars` : ''}.`, {
        ...out, sources: [links.sitePage(`/firms/${s}/traders`, `${s} traders`), links.firm(s)],
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('firm_reviews', {
    title: 'Trustpilot scores',
    description: 'Trustpilot TrustScore and review count per prop firm, as the firm overview on fundedlytics.com shows them, with the date of the reading and ' +
      'the firm\'s public Trustpilot page. Give a firm for one, or omit it for every firm with a reading. Only the latest reading is kept, so no trend is available.',
    inputSchema: {
      firm: slug.optional().describe('Only this firm'),
      sort: z.enum(['reviews', 'score']).optional().describe('Order for the full list: most reviews (default) or highest score'),
      limit: z.number().int().min(1).max(100).optional().describe('Firms to return, 1-100 (default 20)'),
    },
    outputSchema: moreOutputs.firm_reviews,
    annotations,
  }, async ({ firm, sort, limit }) => {
    const s = firm ? norm(firm) : undefined;
    try {
      const [tp, firms] = await Promise.all([site.trustpilot(), client.firms().catch(() => [])]);
      const names = new Map(firms.map((f) => [f.slug, f.name]));
      let ratings = Object.entries(tp.ratings).map(([k, v]) => ({ slug: k, name: names.get(k) ?? k, trustScore: v.score, reviews: v.reviews, asOf: v.asOf, url: v.url }));
      if (s) {
        ratings = ratings.filter((r) => r.slug === s);
        if (!ratings.length) return fail(new ApiError('not_found', `No Trustpilot reading for "${s}". Call list_firms for slugs; some firms have no clear Trustpilot profile.`, { url: '' }));
      }
      const key = sort ?? 'reviews';
      ratings.sort((a, b) => (key === 'score' ? (b.trustScore ?? -1) - (a.trustScore ?? -1) : (b.reviews ?? -1) - (a.reviews ?? -1)) || a.name.localeCompare(b.name));
      ratings = ratings.slice(0, limit ?? 20);
      const head = ratings.slice(0, 3).map((r) => `${r.name} ${r.trustScore ?? 'n/a'} (${r.reviews ?? 'n/a'} reviews, ${r.asOf ?? 'n/a'})`).join(', ');
      return ok(moreOutputs.firm_reviews, `Trustpilot: ${head || 'no readings'}.`, {
        count: ratings.length, ratings,
        note: 'Read from each firm\'s public Trustpilot page every day or two; only the latest reading is kept, so there is no trend. A review score is not a payout record.',
        sources: [s ? links.firm(s) : links.home(), ...ratings.slice(0, 3).map((r) => ({ label: `${r.name} on Trustpilot`, url: r.url }))],
      });
    } catch (e) { return fail(e, s ? { firm: s } : undefined); }
  });

  registerTool('execution_costs', {
    title: 'Spreads, fills and slippage',
    description: 'Execution costs at one prop firm: the platforms it offers, its execution model, any slippage statement, the spreads and commissions it ' +
      'publishes per symbol (each with source and date) and a round-trip cost estimate from them, plus slippage traders reported on fundedlytics.com ' +
      '(median and p90 by instrument and session, shown once enough traders report) and counts of public trader posts about slippage, spreads, fills and outages.' +
      VERIFY_HINT.replace('Rows carry', 'The published figures carry'),
    inputSchema: { firm: slug },
    outputSchema: moreOutputs.execution_costs,
    annotations,
  }, async ({ firm }) => {
    const s = norm(firm);
    const missing: string[] = [];
    const settle = async <T,>(p: Promise<T>, what: string): Promise<T | null> => {
      try { return await p; } catch (e) { if (e instanceof ApiError) { missing.push(`${what}: ${e.code}`); return null; } throw e; }
    };
    try {
      const [cond, exec] = await Promise.all([settle(client.conditionsFor(s), 'published costs'), settle(site.execution(s), 'self-reported fills and trader reports')]);
      if (!cond && !exec) return fail(new ApiError('not_found', `No execution data for "${s}". Call list_firms for slugs.`, { url: '' }), { firm: s });
      const stat = (x: { label: string; unit: string; fills: number; reporters: number; median: number | null; p90: number | null }) =>
        ({ label: x.label, unit: x.unit, fills: x.fills, reporters: x.reporters, median: x.median, p90: x.p90 });
      const pick = <T extends { value: unknown; source: string | null; checkedOn: string | null }>(x: T | undefined) =>
        ({ value: (x?.value ?? null) as T['value'], source: x?.source ?? null, checkedOn: x?.checkedOn ?? null });
      const name = cond?.name ?? s;
      // Held conditions: the published spreads, commissions and the estimates built from them are withheld.
      const held = isHeld(cond?.verify);
      const estimates = (cond?.derived.estimates ?? []).map((e) => ({ symbol: e.symbol, example: e.example, estBps: held ? null : e.estBps, costUsd: held ? null : e.costUsd, formula: e.formula, partial: e.partial, asOf: e.asOf }));
      const cheapest = estimates.filter((e) => e.estBps !== null && !e.partial).sort((a, b) => a.estBps! - b.estBps!)[0];
      const head = [
        cond ? `${cond.costs.length} published cost line(s)${held ? ', figures held for re-check' : cheapest ? `, cheapest estimate ${cheapest.estBps} bps on ${cheapest.symbol}` : ''} (${mark(cond.verify).verified})` : null,
        exec ? `${exec.fills.total} self-reported fill(s) from ${exec.fills.reporters} trader(s)${exec.fills.overallBps.median !== null ? `, median slippage ${exec.fills.overallBps.median} bps` : ''}; ${exec.reports.total} public trader report(s)` : null,
      ].filter(Boolean).join('; ');
      return ok(moreOutputs.execution_costs, `${name}: ${head}.`, {
        firm: s, name, ...mark(cond?.verify),
        platforms: pick(cond?.platforms), executionModel: pick(cond?.execution), slippageStatement: pick(cond?.slippage),
        publishedCosts: (cond?.costs ?? []).map((c) => ({ symbol: c.symbol, assetClass: c.assetClass, spread: held ? null : c.spread, spreadUnit: c.spreadUnit, spreadKind: c.spreadKind, commission: held ? null : c.commission, commissionUnit: c.commissionUnit, source: c.source, checkedOn: c.checkedOn, note: held ? null : c.note ?? null })),
        estimates,
        selfReportedFills: exec ? {
          fills: exec.fills.total, reporters: exec.fills.reporters, minSample: exec.minSample,
          overall: { median: exec.fills.overallBps.median, p90: exec.fills.overallBps.p90, unit: exec.fills.overallBps.unit },
          byInstrument: exec.fills.byInstrument.map(stat), bySession: exec.fills.bySession.map(stat),
        } : null,
        traderReports: exec ? {
          total: exec.reports.total, sources: exec.reports.sources, byTopic: exec.reports.byTopic, statedSlippage: exec.reports.statedSlippage,
          negativeShare: exec.reports.negativeShare, updatedAt: exec.reports.updatedAt,
        } : null,
        missing,
        sources: [links.firm(s, name), links.apiEndpoint(`/api/conditions/${s}`, 'Conditions API')],
      });
    } catch (e) { return fail(e, { firm: s }); }
  });

  registerTool('market_stats', {
    title: 'Prop-firm market totals',
    description: 'Industry totals from verified on-chain payouts, as on fundedlytics.com/stats: USD paid, payouts, wallets and firms paying in the last 30 and 7 days ' +
      'with the change against the period before, the median payout, the largest payout in 30 days, each firm\'s share of the 30 day total, and the split by ' +
      'market (firm category). Off-chain payouts are not counted, so totals are a lower bound.',
    inputSchema: {
      market: z.enum(['crypto', 'futures', 'forex', 'multi']).optional().describe('Only firms of this category in shareByFirm'),
      limit: z.number().int().min(1).max(100).optional().describe('Firms in shareByFirm, 1-100 (default 10)'),
    },
    outputSchema: moreOutputs.market_stats,
    annotations,
  }, async ({ market: m, limit }) => {
    try {
      const s = await site.stats();
      const t = s.d30;
      const d7 = s.d7;
      const firms = s.firms.filter((f) => !m || f.category === m).sort((a, b) => b.paid - a.paid).slice(0, limit ?? 10)
        .map((f) => ({ slug: f.slug, name: f.name, market: f.category, paidUsd: f.paid, sharePct: pct(f.paid, t.paid), paidChangePct: change(f.paid, f.prevPaid) }));
      const ch = change(t.paid, t.previous?.paid);
      return ok(moreOutputs.market_stats, `${t.firmsPaying} prop firms paid ${money(t.paid)} on-chain in the 30 days to ${t.to.slice(0, 10)}${ch !== null ? ` (${ch > 0 ? '+' : ''}${ch}% on the 30 days before)` : ''}, ` +
        `${t.payouts.toLocaleString('en-US')} payouts to ${t.wallets.toLocaleString('en-US')} wallets.${firms[0] ? ` Largest share: ${firms[0].name} ${firms[0].sharePct}%.` : ''}`, {
        d30: { paidUsd: t.paid, payouts: t.payouts, wallets: t.wallets, medianPayoutUsd: t.median, firmsPaying: t.firmsPaying, paidChangePct: ch, from: t.from, to: t.to },
        d7: d7 ? { paidUsd: d7.paid, payouts: d7.payouts, wallets: d7.wallets, firmsPaying: d7.firmsPaying, paidChangePct: change(d7.paid, d7.previous?.paid), from: d7.from, to: d7.to } : null,
        largest30d: t.largest, shareByFirm: firms,
        shareByMarket: s.byMarket.map((x) => ({ market: x.market, paidUsd: Math.round(x.paid * 100) / 100, sharePct: pct(x.paid, t.paid), firms: x.firms })),
        asOf: t.generatedAt,
        caveat: 'On-chain payouts only (stablecoin transfers from firm-controlled addresses); payouts by bank, card or PayPal are not visible, so totals are a lower bound.',
        sources: [links.sitePage('/stats', 'Prop firm payout stats'), links.sitePage('/analytics', 'Payout analytics'), links.methodology()],
      });
    } catch (e) { return fail(e); }
  });

  registerTool('glossary', {
    title: 'Prop-firm glossary',
    description: 'Plain-English meaning of a prop-firm rule term from fundedlytics.com/glossary (trailing drawdown, consistency rule, profit split, ...), ' +
      'with related terms and the lists that filter on it. Give a term (name, slug or a common alternative name); omit it to list every term.',
    inputSchema: { term: z.string().min(2).max(60).optional().describe('Term to look up, e.g. "trailing drawdown" or "consistency rule"') },
    outputSchema: moreOutputs.glossary,
    annotations,
  }, async ({ term }) => {
    try {
      const { terms } = await site.glossary();
      const full = (t: (typeof terms)[number]) => ({
        slug: t.slug, term: t.term, aka: t.aka, short: t.short, definition: t.definition, url: url(t.path), related: t.related,
        lists: t.lists.map((l) => ({ label: l.label, url: url(l.href) })),
      });
      if (!term) {
        const all = terms.map((t) => ({ slug: t.slug, term: t.term, aka: t.aka, short: t.short, url: url(t.path) }));
        return ok(moreOutputs.glossary, `${all.length} glossary terms.`, { query: null, count: all.length, terms: all, sources: [links.sitePage('/glossary', 'Glossary')] });
      }
      const q = norm(term).replace(/[-_]+/g, ' ');
      const names = (t: (typeof terms)[number]) => [t.slug.replace(/-/g, ' '), t.term, ...t.aka].map((x) => x.toLowerCase());
      let hits = terms.filter((t) => names(t).includes(q));
      if (!hits.length) hits = terms.filter((t) => names(t).some((n) => n.includes(q) || q.includes(n)));
      if (!hits.length) {
        return fail(new ApiError('not_found', `"${term}" is not in the glossary. Terms: ${terms.map((t) => t.term).join(', ')}.`, { url: '' }));
      }
      const out = hits.slice(0, 5).map(full);
      return ok(moreOutputs.glossary, `${out[0]!.term}: ${out[0]!.short}`, { query: term, count: out.length, terms: out, sources: out.map((t) => ({ label: t.term, url: t.url })) });
    } catch (e) { return fail(e); }
  });

  registerTool('reports', {
    title: 'Latest research reports',
    description: 'The latest Fundedlytics research reports from fundedlytics.com/reports, newest first: the monthly Payout Ledger and data studies, each with ' +
      'title, kind, published and updated dates, a one-line summary and its URL.',
    inputSchema: {
      kind: z.enum(['monthly', 'study']).optional().describe('monthly = The Payout Ledger; study = data studies'),
      limit: z.number().int().min(1).max(20).optional().describe('Reports to return, 1-20 (default 5)'),
    },
    outputSchema: moreOutputs.reports,
    annotations,
  }, async ({ kind, limit }) => {
    try {
      const data = await site.reports();
      const list = data.reports.filter((r) => !kind || r.kind === kind).slice(0, limit ?? 5)
        .map((r) => ({ title: r.title, kind: r.kind, summary: r.summary, published: r.published, updated: r.updated, url: url(r.path) }));
      return ok(moreOutputs.reports, list[0] ? `Latest: ${list[0].title} (${list[0].published}). ${list.length} report(s).` : 'No reports yet.', {
        count: list.length, author: data.author, reports: list,
        sources: [links.sitePage('/reports', 'Fundedlytics Reports'), links.sitePage('/reports/feed.xml', 'Reports RSS')],
      });
    } catch (e) { return fail(e); }
  });
}
