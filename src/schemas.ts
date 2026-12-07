// Zod mirrors of the Fundedlytics public API contract (shared/types.ts).
// The package is published standalone, so it cannot import the monorepo file;
// test/contract.test.ts fails typecheck if these drift from shared/types.ts.
import * as z from 'zod';

export const ChainSchema = z.enum(['ethereum', 'arbitrum', 'base', 'optimism', 'polygon', 'bsc', 'hyperevm', 'solana', 'ton', 'tron']);
export const FirmCategorySchema = z.enum(['crypto', 'futures', 'forex', 'multi']);

const usd = z.number().describe('USD, 2 decimals');
const iso = z.string().describe('ISO 8601 UTC timestamp');

export const SummarySchema = z.object({
  updatedAt: iso,
  firms: z.number(),
  paid7d: usd, paid30d: usd, paidAll: usd,
  payouts7d: z.number(), payouts30d: z.number(),
  wallets7d: z.number(), wallets30d: z.number(),
});

export const AffiliateSchema = z.object({
  url: z.string().describe('Link to the firm\'s site through fundedlytics.com/go/<slug>?src=mcp; an affiliate link when mode is link or both'),
  mode: z.enum(['link', 'code', 'both', 'none']).describe('link: the link carries Fundedlytics attribution; code: the code does; both; none: plain link, no programme'),
  code: z.string().optional().describe('Fundedlytics affiliate code, when there is one. Fundedlytics may earn a commission when it is used'),
  discount: z.string().optional().describe('What the code gives, only when checked at checkout'),
  disclosure: z.string().describe('Affiliate disclosure; show it with the link or code'),
  firmDisclosure: z.string().optional().describe('Disclosure the firm requires; show it with the link or code'),
}).describe('Firm link and Fundedlytics affiliate code, if any (API-key connections). Never affects rankings, scores or verdicts.');

export const FirmStatsSchema = z.object({
  slug: z.string(), name: z.string(), category: FirmCategorySchema,
  verifiable: z.boolean().describe('false = listed but no on-chain numbers'),
  rail: z.string(),
  paid7d: usd, paid30d: usd, paidAll: usd,
  payouts7d: z.number(), payouts30d: z.number(), payoutsAll: z.number(),
  wallets7d: z.number(), wallets30d: z.number(),
  median30d: z.number().nullable(), largest30d: z.number().nullable(),
  trend7dPct: z.number().nullable().describe('paid7d vs the previous 7 days, percent'),
  since: z.string().nullable(),
  lastPayoutAt: z.string().nullable(),
  affiliate: AffiliateSchema.optional(),
});

export const FirmSourceSchema = z.object({
  chain: ChainSchema, address: z.string(), label: z.string(), sinceDate: z.string(),
  tokens: z.array(z.string()), explorerUrl: z.string(),
  // api/ extensions (not in shared/types.ts yet): whether this source is indexed and the covered date range.
  indexed: z.boolean().optional().describe('false = chain not indexed yet (e.g. Solana/Tron)'),
  coverageFrom: z.string().nullable().optional(),
  coverageTo: z.string().nullable().optional(),
});

export const FirmDetailSchema = FirmStatsSchema.extend({
  website: z.string(), notes: z.string(),
  sources: z.array(FirmSourceSchema),
  sizeBuckets: z.array(z.object({ min: z.number(), max: z.number().nullable(), count: z.number(), total: z.number() })),
  repeatPayeeRate30d: z.number().nullable(),
  weekday30d: z.array(z.number()).describe('USD paid per weekday, Mon..Sun, last 30 days'),
});

export const PayoutSchema = z.object({
  firm: z.string(), chain: ChainSchema,
  txHash: z.string(), logIndex: z.number(),
  at: iso, to: z.string(), token: z.string(), amount: usd, explorerUrl: z.string(),
});

export const PayoutWithIdSchema = PayoutSchema.extend({ id: z.number().int() });

export const DailyPointSchema = z.object({ day: z.string(), paid: usd, payouts: z.number(), wallets: z.number() });

export const RulePlanSchema = z.object({
  plan: z.string(), accountSize: z.number(), priceUsd: z.number().nullable(),
  steps: z.number().describe('0 = instant funding'),
  profitTargetPct: z.array(z.number()),
  dailyLossPct: z.number().nullable(), dailyLossType: z.enum(['balance', 'equity', 'none', 'other']).nullable(),
  maxLossPct: z.number().nullable(), maxLossType: z.enum(['static', 'trailing', 'eod-trailing', 'other']).nullable(),
  minDays: z.number().nullable(), consistencyPct: z.number().nullable(),
  profitSplitPct: z.number().nullable(), payoutCadence: z.string().nullable(), firstPayoutDays: z.number().nullable(),
  notes: z.string(), source: z.string(),
});

export const RuleChangeSchema = z.object({
  date: z.string(), firm: z.string(), field: z.string(), before: z.string(), after: z.string(), summary: z.string(), source: z.string(),
});

export const FirmRulesSchema = z.object({
  slug: z.string(), name: z.string(), checkedAt: z.string(),
  plans: z.array(RulePlanSchema), changes: z.array(RuleChangeSchema),
  affiliate: AffiliateSchema.optional(),
});

export const PayoutsSinceSchema = z.object({ items: z.array(PayoutWithIdSchema), nextCursor: z.number().int().nullable() });

export const SourceLinkSchema = z.object({ label: z.string(), url: z.string() });

export type Summary = z.infer<typeof SummarySchema>;
export type FirmStats = z.infer<typeof FirmStatsSchema>;
export type FirmDetail = z.infer<typeof FirmDetailSchema>;
export type Payout = z.infer<typeof PayoutSchema>;
export type PayoutWithId = z.infer<typeof PayoutWithIdSchema>;
export type DailyPoint = z.infer<typeof DailyPointSchema>;
export type RulePlan = z.infer<typeof RulePlanSchema>;
export type RuleChange = z.infer<typeof RuleChangeSchema>;
export type FirmRules = z.infer<typeof FirmRulesSchema>;
export type PayoutsSince = z.infer<typeof PayoutsSinceSchema>;
export type SourceLink = z.infer<typeof SourceLinkSchema>;

// ---------- calculators (/api/tools/*). Mirror of api/src/tools.ts result types.
const ruleSourceShape = {
  ruleText: z.string().describe('The rule as recorded (structured fields plus our summary of the official page)'),
  source: z.string().nullable().describe('Official firm URL for the rule'),
  checkedAt: z.string().nullable().describe('When we last checked the official page'),
  lastChanged: z.object({ date: z.string(), field: z.string(), summary: z.string(), source: z.string() }).nullable()
    .describe('Latest dated change of this rule in our log, null if none logged'),
  lastChangedNote: z.string(),
};
const PlanRefSchema = z.object({ name: z.string(), accountSize: z.number(), priceUsd: z.number().nullable(), steps: z.number(), source: z.string() });
const FirmRefSchema = z.object({ slug: z.string(), name: z.string() });
const LinkSchema = z.object({ label: z.string(), url: z.string() });

export const RuleCheckSchema = z.object({
  rule: z.enum(['daily_loss', 'max_drawdown', 'consistency', 'min_trading_days', 'profit_target', 'max_position_size', 'news_trading', 'weekend_holding', 'overnight_holding']),
  label: z.string(),
  status: z.enum(['pass', 'warn', 'breach', 'in_progress', 'not_applicable', 'not_recorded'])
    .describe('not_recorded = the rule is not in our data (never guessed); in_progress = requirement not met yet (target, min days)'),
  hardFail: z.boolean().nullable().describe('true = breaking it ends the account; false = soft (pauses the day, blocks passing or payout); null = not known'),
  closeness: z.object({
    used: z.number(), limit: z.number(), usedPct: z.number(), remaining: z.number(), remainingPct: z.number(),
    at: z.string().nullable(), unit: z.enum(['usd', 'days', 'contracts', 'lots']),
  }).nullable().describe('How close: amount used vs the limit, % used, amount and % left, at the worst day'),
  detail: z.string(),
  ...ruleSourceShape,
});

export const CheckRulesResultSchema = z.object({
  firm: FirmRefSchema, plan: PlanRefSchema, phase: z.enum(['challenge', 'funded']), step: z.number().nullable(),
  verdict: z.enum(['breach', 'warn', 'pass']), summary: z.string(),
  input: z.object({
    mode: z.enum(['trades', 'days']), tradingDays: z.number(), trades: z.number().nullable(), startingBalance: z.number(),
    endBalance: z.number(), netPnl: z.number(), firstDay: z.string(), lastDay: z.string(),
  }),
  checks: z.array(RuleCheckSchema), assumptions: z.array(z.string()), checkedAt: z.string(), sources: z.array(LinkSchema),
});

const CycleUnitSchema = z.enum(['calendar', 'trading', 'qualifying']);
export const PlanCalendarSchema = z.object({
  plan: PlanRefSchema,
  anchor: z.object({ kind: z.enum(['start', 'last_payout']), date: z.string() }),
  cadence: z.object({
    kind: z.enum(['on-demand', 'interval', 'condition', 'not-recorded']), every: z.number().nullable(), unit: CycleUnitSchema.nullable(),
    minCalendarDays: z.number().nullable(), first: z.object({ n: z.number(), unit: CycleUnitSchema }).nullable(),
    text: z.string().nullable(), firstPayoutDays: z.number().nullable(),
  }),
  dates: z.array(z.object({ n: z.number(), date: z.string(), status: z.enum(['eligible_now', 'upcoming']), basis: z.string().describe('The rule this date depends on') })),
  repeats: z.string().nullable(), conditions: z.array(z.string()),
  ...ruleSourceShape,
});
export const PayoutCalendarResultSchema = z.object({
  firm: FirmRefSchema, asOf: z.string(), countsTradingDays: z.string(), plans: z.array(PlanCalendarSchema),
  assumptions: z.array(z.string()), checkedAt: z.string(), sources: z.array(LinkSchema),
});

const ScenarioSchema = z.object({
  name: z.enum(['expected', 'optimistic', 'pessimistic']), passRatePct: z.number(), expectedAttempts: z.number(),
  costUsd: z.number().nullable(), costWithDealUsd: z.number().nullable(),
});
export const PlanCostSchema = z.object({
  plan: PlanRefSchema,
  billing: z.enum(['one-time', 'monthly', 'instant', 'not-recorded']),
  evaluationFee: z.object({ listUsd: z.number().nullable(), usd: z.number().nullable(), basis: z.string() }),
  retry: z.object({ usd: z.number().nullable(), basis: z.string() }),
  activationFee: z.object({ usd: z.number().nullable(), basis: z.string(), alternatives: z.array(z.string()) }),
  deal: z.object({
    id: z.string(), title: z.string(), code: z.string().nullable(), pctMax: z.number(), appliesTo: z.string(), end: z.string().nullable(), source: z.string(), note: z.string(),
  }).nullable(),
  dealsSkipped: z.array(z.string()),
  passRate: z.object({
    pct: z.number(), lowPct: z.number(), highPct: z.number(), origin: z.enum(['input', 'default', 'firm']),
    label: z.string().describe('Where the pass rate comes from; "default" is a generic assumption, not firm data'), source: z.string().nullable(),
  }),
  scenarios: z.array(ScenarioSchema),
  range: z.object({ lowUsd: z.number().nullable(), highUsd: z.number().nullable(), withDealLowUsd: z.number().nullable(), withDealHighUsd: z.number().nullable() }),
  attemptsFor90Pct: z.number(), costFor90PctUsd: z.number().nullable(),
  luck: z.object({ p10Attempts: z.number(), p90Attempts: z.number(), p10CostUsd: z.number().nullable(), p90CostUsd: z.number().nullable() })
    .describe('At the expected pass rate: attempts and cost with a 10% and a 90% chance of having passed'),
  refund: z.string().nullable(), formula: z.string(),
  ...ruleSourceShape,
});
export const CostToFundedResultSchema = z.object({
  firm: FirmRefSchema, plans: z.array(PlanCostSchema), assumptions: z.array(z.string()), checkedAt: z.string(), sources: z.array(LinkSchema),
});

export type CheckRulesResult = z.infer<typeof CheckRulesResultSchema>;
export type PayoutCalendarResult = z.infer<typeof PayoutCalendarResultSchema>;
export type CostToFundedResult = z.infer<typeof CostToFundedResultSchema>;
