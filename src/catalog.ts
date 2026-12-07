// Accounts, deals, launches and ranked lists: the data behind fundedlytics.com /accounts, /deals, /new-accounts and the
// /best-prop-firms family, as the MCP tools find_accounts, deals, launches, firm_profile and rank_firms use it.
// Sources: /accounts/data and /best-prop-firms/data (the site's own JSON, app/), /api/deals, /api/launches,
// /api/conditions. Nothing here makes up a price, code or figure: every value is read from those sources.
import * as z from 'zod';
import { FirmCategorySchema } from './schemas.ts';
import { isHeld, mark, RowVerifySchema, type VerifyMark } from './verify.ts';

// ---------- source shapes ----------

const LossType = z.enum(['balance', 'equity', 'none', 'other']).nullable();
const MaxType = z.enum(['static', 'trailing', 'eod-trailing', 'other']).nullable();

/** One purchasable account of one firm (app/src/lib/accounts.ts AccountRow). */
export const AccountRowSchema = z.object({
  id: z.string(), slug: z.string(), firm: z.string(), category: FirmCategorySchema.nullable(),
  plan: z.string(), size: z.number(), price: z.number().nullable(), monthly: z.boolean(), steps: z.number(),
  target: z.array(z.number()), daily: z.number().nullable(), dailyType: LossType, max: z.number().nullable(), maxType: MaxType,
  room: z.number().nullable(), perK: z.number().nullable(), minDays: z.number().nullable(), consistency: z.number().nullable(),
  split: z.number().nullable(), cadence: z.string().nullable(), first: z.number().nullable(), paid30d: z.number().nullable(),
  source: z.string(), checked: z.string(), href: z.string().nullable(),
  verify: RowVerifySchema.optional(),
});
export type AccountRow = z.infer<typeof AccountRowSchema>;
export const AccountsDataSchema = z.object({ rows: z.array(AccountRowSchema) });

const AssetTag = z.enum(['crypto', 'futures', 'forex', 'multi']).nullable();

/** GET /api/deals item (shared/feeds.ts Deal). */
export const DealSchema = z.object({
  id: z.string(), firm: z.string(), name: z.string(), title: z.string(),
  kind: z.enum(['sitewide', 'code', 'free-reset', 'bogo', 'price-drop', 'other']),
  pctMax: z.number().nullable(), code: z.string().nullable(), appliesTo: z.string(),
  start: z.string().nullable(), end: z.string().nullable(), source: z.string(),
  sourceKind: z.enum(['site', 'banner', 'x', 'announcement', 'pricing', 'email']), origin: z.enum(['curated', 'watcher', 'email']),
  firstSeen: z.string(), lastSeen: z.string(), status: z.enum(['active', 'expired']), endedOn: z.string().nullable(),
  endingSoon: z.boolean(), isNew: z.boolean(), assetClass: AssetTag, checkedAt: z.string().nullable(),
  emailSeenAt: z.string().nullable().optional(),
  verify: RowVerifySchema.optional(),
});
export type Deal = z.infer<typeof DealSchema>;

/** GET /api/launches item (shared/feeds.ts Launch). */
export const LaunchSchema = z.object({
  id: z.string(), firm: z.string(), name: z.string(), title: z.string(),
  kind: z.enum(['plan', 'size', 'platform', 'instant', 'feature']),
  sizes: z.array(z.number()), priceMin: z.number().nullable(), priceMax: z.number().nullable(),
  targetPct: z.number().nullable(), maxLossPct: z.number().nullable(), dailyLossPct: z.number().nullable(), splitPct: z.number().nullable(),
  summary: z.string(), date: z.string(), source: z.string(),
  origin: z.enum(['curated', 'watcher', 'email']), sourceKind: z.enum(['site', 'banner', 'x', 'announcement', 'pricing', 'email']),
  assetClass: AssetTag, isNew: z.boolean(),
});
export type Launch = z.infer<typeof LaunchSchema>;

/** GET /api/conditions item: only the fields these tools read (shared/conditions.ts ConditionsSummary). */
export const ConditionsSummarySchema = z.object({
  slug: z.string(), name: z.string(), checkedAt: z.string(), assetClasses: z.array(z.string()), platforms: z.array(z.string()),
  verify: RowVerifySchema.optional(),
});
export type ConditionsSummary = z.infer<typeof ConditionsSummarySchema>;

// ---------- markets ----------

export const MARKETS = ['futures', 'forex', 'crypto', 'stocks'] as const;
export type Market = (typeof MARKETS)[number];

/**
 * Markets a firm offers: the asset classes on its own pages (conditions data) when we have them, else its category
 * ("multi" counts as forex). Same rule as the site's /best-prop-firms market pages (app/src/lib/best.ts assetTest).
 */
export function marketsOf(assetClasses: readonly string[] | undefined, category: string | null): Market[] {
  if (assetClasses?.length) return MARKETS.filter((m) => assetClasses.includes(m));
  if (category === 'multi') return ['forex'];
  return category && (MARKETS as readonly string[]).includes(category) ? [category as Market] : [];
}

// ---------- which deal covers which plan ----------
// MIRROR: api/src/tools.ts dealApplies + pickDeal (cost_to_funded); test/catalog.test.ts checks they agree.

const GENERIC = new Set(['step', 'evaluation', 'evaluations', 'account', 'accounts', 'plan', 'plans', 'challenge', 'challenges', 'standard', 'all', 'any',
  'the', 'and', 'with', 'for', 'off', 'new', 'size', 'sizes', 'one', 'two', 'time', 'only', 'first', 'purchase']);
const ASSET_WORDS: Record<string, string[]> = { futures: ['futures'], crypto: ['crypto', 'perp', 'perps', 'perpetual', 'perpetuals'], forex: ['forex', 'cfd', 'cfds'], multi: [] };

/** Whether a deal's own words cover this plan: no other product named, size and asset class match, not excluded. */
export function dealApplies(d: Pick<Deal, 'title' | 'appliesTo'>, p: { plan: string; accountSize: number }, firmPlans: readonly string[], category: string | null): { ok: boolean; why: string } {
  const text = `${d.title}. ${d.appliesTo}`.toLowerCase();
  const name = p.plan.toLowerCase();
  const words = (s: string) => s.split(/[^a-z0-9+]+/).filter((w) => w.length > 2 && !/^\d/.test(w) && !GENERIC.has(w));
  for (const m of text.matchAll(/\b(?:not|except|excluding|excludes)\b([^.;]{0,60})/g)) {
    const hit = words(m[1] ?? '').find((w) => name.includes(w));
    if (hit) return { ok: false, why: `excludes "${hit}"` };
  }
  const sizes = [...text.matchAll(/\$?(\d+(?:\.\d+)?)k\b/g)].map((m) => Number(m[1]) * 1000);
  if (sizes.length && !sizes.includes(p.accountSize)) return { ok: false, why: `only for ${sizes.map((x) => `${x / 1000}K`).join('/')} accounts` };
  const planWords = new Set(firmPlans.flatMap((x) => words(x.toLowerCase())));
  const named = words(text.replace(/\b(?:not|except|excluding|excludes)\b[^.;]{0,60}/g, '')).filter((w) => planWords.has(w));
  if (named.length && !named.some((w) => name.includes(w))) return { ok: false, why: `names other plans (${[...new Set(named)].join(', ')})` };
  const assets = [...text.matchAll(/\b(perps?|perpetuals?|futures|forex|cfds?|crypto)\b/g)].map((m) => m[1]!);
  if (assets.length) {
    const own = ASSET_WORDS[category ?? 'multi'] ?? [];
    if (!assets.some((a) => name.includes(a) || own.includes(a))) return { ok: false, why: `for ${[...new Set(assets)].join('/')} accounts` };
  }
  return { ok: true, why: 'covers this plan by its own wording' };
}

/** Best active percentage-off deal (code or sitewide) whose wording covers the plan, or null. */
export function pickDeal(deals: readonly Deal[], p: { plan: string; accountSize: number }, firmPlans: readonly string[], category: string | null): Deal | null {
  const usable = deals.filter((d) => d.status === 'active' && !isHeld(d.verify) && d.pctMax !== null && d.pctMax > 0 && (d.kind === 'code' || d.kind === 'sitewide')
    && !/trading fee|commission|spread|reset only/i.test(d.title)).sort((a, b) => (b.pctMax ?? 0) - (a.pctMax ?? 0));
  return usable.find((d) => dealApplies(d, p, firmPlans, category).ok) ?? null;
}

/** "up to" in the firm's own title: the figure is a top rate, not a flat one. */
export const isUpTo = (title: string): boolean => /\bup to\b/i.test(title);
const cents = (n: number) => Math.round(n * 100) / 100;

// ---------- find_accounts ----------

export type Steps = 'instant' | '1' | '2' | '3';
export type AccountSort = 'price' | 'effective_price' | 'price_per_1k_size' | 'price_per_1k_max_loss';

export interface AccountQuery {
  market?: Market | undefined;
  minSize?: number | undefined;
  maxSize?: number | undefined;
  maxPrice?: number | undefined;
  steps?: Steps | undefined;
  drawdown?: 'static' | 'trailing' | 'eod-trailing' | undefined;
  minSplit?: number | undefined;
  platform?: string | undefined;
  firm?: string | undefined;
  hasDeal?: boolean | undefined;
  sort?: AccountSort | undefined;
  limit?: number | undefined;
}

export interface AccountResult extends VerifyMark {
  firm: string; firmName: string; plan: string; size: number;
  listPrice: number | null; monthly: boolean;
  deal: (VerifyMark & { price: number; pctOff: number; upTo: boolean; code: string | null; title: string; appliesTo: string; end: string | null; source: string; lastChecked: string }) | null;
  effectivePrice: number | null;
  pricePer1kSize: number | null; pricePer1kMaxLoss: number | null;
  steps: number; targetsPct: number[];
  dailyLossPct: number | null; dailyLossType: AccountRow['dailyType'];
  maxLossPct: number | null; maxLossType: AccountRow['maxType']; maxLossUsd: number | null;
  splitPct: number | null; payoutCadence: string | null; firstPayoutDays: number | null; minDays: number | null; consistencyPct: number | null;
  markets: Market[]; platforms: string[] | null;
  source: string; lastChecked: string; page: string | null;
}

const STEPS: Record<Steps, number> = { instant: 0, '1': 1, '2': 2, '3': 3 };

/** An account row with its figures removed (held for re-check): firm, plan, size and steps stay. */
export function holdRow(r: AccountRow): AccountRow {
  return {
    ...r, price: null, target: [], daily: null, dailyType: null, max: null, maxType: null, room: null, perK: null,
    minDays: null, consistency: null, split: null, cadence: null, first: null,
  };
}

export function findAccounts(rows: readonly AccountRow[], deals: readonly Deal[], conditions: readonly ConditionsSummary[], q: AccountQuery, siteUrl: string): { total: number; results: AccountResult[] } {
  const cond = new Map(conditions.map((c) => [c.slug, c]));
  const dealsBy = new Map<string, Deal[]>();
  for (const d of deals) if (d.status === 'active') dealsBy.set(d.firm, [...(dealsBy.get(d.firm) ?? []), d]);
  const plansBy = new Map<string, string[]>();
  for (const r of rows) plansBy.set(r.slug, [...(plansBy.get(r.slug) ?? []), r.plan]);
  const platform = q.platform?.trim().toLowerCase();

  const out: AccountResult[] = [];
  for (const raw of rows) {
    // Held rows lose their figures first, so no filter, sort or deal price ever uses a held value.
    const r = isHeld(raw.verify) ? holdRow(raw) : raw;
    if (q.firm && r.slug !== q.firm) continue;
    if (q.steps !== undefined && r.steps !== STEPS[q.steps]) continue;
    if (q.minSize !== undefined && r.size < q.minSize) continue;
    if (q.maxSize !== undefined && r.size > q.maxSize) continue;
    if (q.drawdown && r.maxType !== q.drawdown) continue;
    if (q.minSplit !== undefined && (r.split === null || r.split < q.minSplit)) continue;
    const c = cond.get(r.slug);
    const markets = marketsOf(c?.assetClasses, r.category);
    if (q.market && !markets.includes(q.market)) continue;
    if (platform && !c?.platforms.some((p) => p.toLowerCase().includes(platform))) continue;

    const d = r.price !== null && r.price > 0 ? pickDeal(dealsBy.get(r.slug) ?? [], { plan: r.plan, accountSize: r.size }, plansBy.get(r.slug) ?? [], r.category) : null;
    if (q.hasDeal && !d) continue;
    const deal = d && r.price !== null ? {
      price: cents(r.price * (1 - (d.pctMax ?? 0) / 100)), pctOff: d.pctMax ?? 0, upTo: isUpTo(d.title), code: d.code, title: d.title,
      appliesTo: d.appliesTo, end: d.end, source: d.source, lastChecked: d.checkedAt ?? d.lastSeen, ...mark(d.verify),
    } : null;
    const effectivePrice = deal ? deal.price : r.price;
    if (q.maxPrice !== undefined && (effectivePrice === null || effectivePrice > q.maxPrice)) continue;
    out.push({
      firm: r.slug, firmName: r.firm, plan: r.plan, size: r.size, listPrice: r.price, monthly: r.monthly, deal, effectivePrice,
      pricePer1kSize: r.price !== null && r.size > 0 ? cents((r.price / r.size) * 1000) : null, pricePer1kMaxLoss: r.perK,
      steps: r.steps, targetsPct: r.target, dailyLossPct: r.daily, dailyLossType: r.dailyType, maxLossPct: r.max, maxLossType: r.maxType, maxLossUsd: r.room,
      splitPct: r.split, payoutCadence: r.cadence, firstPayoutDays: r.first, minDays: r.minDays, consistencyPct: r.consistency,
      markets, platforms: c ? c.platforms : null,
      source: r.source, lastChecked: r.checked, page: r.href ? siteUrl + r.href : null, ...mark(r.verify),
    });
  }
  const key = q.sort ?? 'price';
  const val = (a: AccountResult): number | null =>
    key === 'price' ? a.listPrice : key === 'effective_price' ? a.effectivePrice : key === 'price_per_1k_size' ? a.pricePer1kSize : a.pricePer1kMaxLoss;
  out.sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return x - y || a.size - b.size || a.firmName.localeCompare(b.firmName) || a.plan.localeCompare(b.plan);
  });
  return { total: out.length, results: out.slice(0, q.limit ?? 20) };
}

// ---------- deals ----------

/** Our affiliate code as the deals table shows it (app/src/components/feeds/deal-rows.ts offerRow). */
export interface DealCode {
  slug: string;
  code: string;
  /** Only when the discount was seen at checkout. */
  discountPct: number | null;
  discountText: string;
  terms: string | null;
  expires: string | null;
  checkedAt: string | null;
  firmDisclosure: string | null;
}

/** The deals page footnote (app/src/components/feeds/DealsExplorer.tsx), word for word. */
export const DEALS_DISCLOSURE =
  'Deals that say "our code" use our affiliate code and pay us a commission. Every other deal is published by the firm itself and earns us nothing.';

export interface DealResult extends VerifyMark {
  id: string; firm: string; firmName: string; title: string;
  ours: boolean; source: 'firm' | 'affiliate';
  kind: Deal['kind'] | 'affiliate_code';
  discountPct: number | null; upTo: boolean; code: string | null; appliesTo: string | null;
  start: string | null; end: string | null; endingSoon: boolean;
  sourceUrl: string | null; sourceKind: Deal['sourceKind'] | null;
  firstSeen: string | null; lastChecked: string | null; seenInFirmEmail: string | null;
  markets: Market[];
  firmDisclosure: string | null;
}

export interface DealQuery { firm?: string | undefined; market?: Market | undefined; minDiscountPct?: number | undefined; endingSoon?: boolean | undefined; limit?: number | undefined }

const SOON_MS = 72 * 3_600_000;

export function dealResults(
  deals: readonly Deal[], ours: readonly DealCode[], names: ReadonlyMap<string, string>, conditions: readonly ConditionsSummary[],
  q: DealQuery, now: number,
): { total: number; results: DealResult[] } {
  const cond = new Map(conditions.map((c) => [c.slug, c]));
  const asset = new Map(deals.map((d) => [d.firm, d.assetClass]));
  const marketsFor = (slug: string, tag: string | null) => marketsOf(cond.get(slug)?.assetClasses, tag);
  const rows: DealResult[] = deals.filter((d) => d.status === 'active').map((d) => {
    // Held: the percentage, code and the firm's wording (which carries them) are withheld.
    const held = isHeld(d.verify);
    return {
      id: d.id, firm: d.firm, firmName: d.name, title: held ? `${d.name} deal, held for re-check` : d.title, ours: false, source: 'firm', kind: d.kind,
      discountPct: held ? null : d.pctMax, upTo: !held && d.pctMax !== null && isUpTo(d.title), code: held ? null : d.code, appliesTo: held ? null : d.appliesTo || null,
      start: d.start, end: d.end, endingSoon: d.endingSoon, sourceUrl: d.source, sourceKind: d.sourceKind,
      firstSeen: d.firstSeen, lastChecked: d.checkedAt ?? d.lastSeen, seenInFirmEmail: d.emailSeenAt ?? null,
      markets: marketsFor(d.firm, d.assetClass), firmDisclosure: null, ...mark(d.verify),
    };
  });
  for (const o of ours) {
    const text = o.discountText.trim() || null;
    const endMs = o.expires ? Date.parse(o.expires) : NaN;
    rows.push({
      id: `ours-${o.slug}`, firm: o.slug, firmName: names.get(o.slug) ?? o.slug,
      title: text ? `${text} with our code` : o.discountPct ? `${o.discountPct}% off with our code` : 'Our code, entered at checkout',
      ours: true, source: 'affiliate', kind: 'affiliate_code', discountPct: o.discountPct, upTo: false, code: o.code, appliesTo: o.terms?.trim() || null,
      start: null, end: o.expires, endingSoon: Number.isFinite(endMs) && endMs - now <= SOON_MS,
      sourceUrl: null, sourceKind: null, firstSeen: null, lastChecked: o.checkedAt, seenInFirmEmail: null,
      markets: marketsFor(o.slug, asset.get(o.slug) ?? null), firmDisclosure: o.firmDisclosure, ...mark(null),
    });
  }
  const filtered = rows.filter((r) => (!q.firm || r.firm === q.firm)
    && (!q.market || r.markets.includes(q.market))
    && (q.minDiscountPct === undefined || (r.discountPct !== null && r.discountPct >= q.minDiscountPct))
    && (!q.endingSoon || r.endingSoon));
  // The deals table's order: ends soonest first, no stated end last; then newest.
  const endMs = (r: DealResult) => { const t = Date.parse(r.end ?? ''); return Number.isFinite(t) ? t : Infinity; };
  filtered.sort((a, b) => endMs(a) - endMs(b) || (b.firstSeen ?? '').localeCompare(a.firstSeen ?? '') || a.firmName.localeCompare(b.firmName));
  return { total: filtered.length, results: filtered.slice(0, q.limit ?? 50) };
}

// ---------- ranked lists (/best-prop-firms/data) ----------

export const ScorePartsSchema = z.object({ paid: z.number(), traders: z.number(), checks: z.number(), pnl: z.number(), speed: z.number(), stability: z.number() });

export const ListsDataSchema = z.object({
  generatedAt: z.string(),
  best: z.object({
    path: z.string(), basis: z.string(), checksComputedAt: z.string().nullable(),
    ranked: z.array(z.object({
      rank: z.number(), slug: z.string(), name: z.string(), category: FirmCategorySchema, markets: z.array(z.enum(MARKETS)),
      score: z.number(), parts: ScorePartsSchema, verdict: z.string(), verdictText: z.string(),
      paid30d: z.number(), payouts30d: z.number(), wallets30d: z.number(),
    })),
    unranked: z.array(z.object({ slug: z.string(), name: z.string(), category: FirmCategorySchema, markets: z.array(z.enum(MARKETS)), reason: z.string().nullable() })),
  }).nullable(),
  lists: z.array(z.object({
    kind: z.enum(['cheapest', 'instant-funding', 'static-drawdown', 'fastest-payout']),
    path: z.string(), title: z.string(), basis: z.string(), sortNote: z.string(), firmsTracked: z.number(),
    entries: z.array(z.object({ rank: z.number(), count: z.number(), markets: z.array(z.enum(MARKETS)), row: AccountRowSchema })),
  })),
});
export type ListsData = z.infer<typeof ListsDataSchema>;

// ---------- site JSON for the second set of tools ----------

const Payout = z.object({ txHash: z.string(), at: z.string(), to: z.string(), token: z.string(), amount: z.number(), explorerUrl: z.string() });

/** /firms/<slug>/traders/data (app): the Traders tab per window. */
export const TradersDataSchema = z.object({
  firm: z.string(),
  windows: z.array(z.object({
    window: z.enum(['7d', '30d', '90d', 'all']),
    firm: z.object({
      paid: z.number(), payouts: z.number(), wallets: z.number(), median: z.number().nullable(),
      repeat: z.object({ wallets: z.number(), paid2: z.number(), paid5: z.number(), paid10: z.number() }),
      top10: z.number().nullable(), largest: z.array(Payout),
    }).nullable(),
    rank: z.number().nullable(), firmsPaying: z.number(),
  })),
});
export type TradersData = z.infer<typeof TradersDataSchema>;

const StatsWindow = z.object({
  generatedAt: z.string(), from: z.string().nullable(), to: z.string(),
  paid: z.number(), payouts: z.number(), wallets: z.number(), median: z.number().nullable(), firmsPaying: z.number(),
  previous: z.object({ paid: z.number(), payouts: z.number(), wallets: z.number(), firmsPaying: z.number() }).nullable(),
  largest: z.object({ firm: z.string(), amount: z.number(), at: z.string(), explorerUrl: z.string() }).nullable(),
});
/** /stats/data (app). */
export const StatsDataSchema = z.object({
  d30: StatsWindow, d7: StatsWindow.nullable(),
  firms: z.array(z.object({ slug: z.string(), name: z.string(), category: z.string().nullable(), paid: z.number(), payouts: z.number(), wallets: z.number(), prevPaid: z.number().nullable() })),
  byMarket: z.array(z.object({ market: z.string(), paid: z.number(), firms: z.number() })),
});
export type StatsData = z.infer<typeof StatsDataSchema>;

/** /glossary/data (app). */
export const GlossaryDataSchema = z.object({
  terms: z.array(z.object({
    slug: z.string(), term: z.string(), aka: z.array(z.string()), short: z.string(), definition: z.string(), path: z.string(),
    lists: z.array(z.object({ href: z.string(), label: z.string() })), related: z.array(z.string()),
  })),
});
export type GlossaryData = z.infer<typeof GlossaryDataSchema>;

/** /reports/data (app). */
export const ReportsDataSchema = z.object({
  author: z.string(),
  reports: z.array(z.object({ slug: z.string(), kind: z.string(), title: z.string(), summary: z.string(), published: z.string(), updated: z.string(), path: z.string() })),
});
export type ReportsData = z.infer<typeof ReportsDataSchema>;

/** GET /hub/trustpilot (public). */
export const TrustpilotDataSchema = z.object({
  ratings: z.record(z.string(), z.object({ url: z.string(), score: z.number().nullable(), reviews: z.number().nullable(), asOf: z.string().nullable() })),
});
export type TrustpilotData = z.infer<typeof TrustpilotDataSchema>;

const FillStats = z.object({ key: z.string(), label: z.string(), unit: z.string(), fills: z.number(), reporters: z.number(), median: z.number().nullable(), p90: z.number().nullable() });
/** GET /hub/execution/firm/<slug> (public): self-reported fills and trader reports (shared/execution.ts FirmExecution). */
export const ExecutionDataSchema = z.object({
  firm: z.string(), minSample: z.number(),
  fills: z.object({ total: z.number(), reporters: z.number(), overallBps: FillStats, byInstrument: z.array(FillStats), bySession: z.array(FillStats) }),
  reports: z.object({
    total: z.number(), sources: z.number(), byTopic: z.array(z.object({ topic: z.string(), n: z.number() })),
    statedSlippage: z.object({ unit: z.string(), median: z.number(), n: z.number() }).nullable(),
    negativeShare: z.number().nullable(), updatedAt: z.string().nullable(),
  }).passthrough(),
});
export type ExecutionData = z.infer<typeof ExecutionDataSchema>;

const Sourced = <T extends z.ZodTypeAny>(t: T) => z.object({ value: t.nullable(), source: z.string().nullable(), checkedOn: z.string().nullable(), note: z.string().optional() });
/** GET /api/conditions/<slug>: only the cost and execution fields (shared/conditions.ts FirmConditions). */
export const FirmConditionsSchema = z.object({
  slug: z.string(), name: z.string(), checkedAt: z.string(), verify: RowVerifySchema.optional(),
  platforms: Sourced(z.array(z.string())), execution: Sourced(z.string()), slippage: Sourced(z.string()),
  costs: z.array(z.object({
    symbol: z.string(), assetClass: z.string(), spread: z.number().nullable(), spreadUnit: z.string().nullable(), spreadKind: z.string().nullable(),
    commission: z.number().nullable(), commissionUnit: z.string().nullable(), source: z.string().nullable(), checkedOn: z.string().nullable(), note: z.string().optional(),
  })),
  derived: z.object({
    estimates: z.array(z.object({
      symbol: z.string(), assetClass: z.string(), example: z.string(), estBps: z.number().nullable(), costUsd: z.number().nullable(),
      notionalUsd: z.number().nullable(), formula: z.string(), partial: z.boolean(), asOf: z.string(),
    })),
    minEstBps: z.number().nullable(),
  }).passthrough(),
});
export type FirmConditions = z.infer<typeof FirmConditionsSchema>;
