// GET /api/firms/:slug/health (api/src/health.ts; the site's firm Health tab, app/src/components/firm-page/HealthModule.tsx).
// Validated loosely (extra fields pass), then cut to what the Health tab shows: no runway figure (the site never shows
// it) and no chart series.
import * as z from 'zod';

const num = z.number().nullable();

const CadenceSchema = z.object({
  status: z.enum(['ok', 'not_available']), reason: z.string().nullable(),
  lastPayoutAt: z.string().nullable(), measuredTo: z.string().nullable(),
  hoursSinceLast: num, usualGapHours: num, quiet: z.boolean(),
  last7d: z.object({ payouts: z.number(), paidUsd: z.number() }),
  baseline7d: z.object({ payouts: z.number(), paidUsd: z.number() }).nullable(),
  payoutsChangePct: num, paidChangePct: num, weekdaysDown: num, slowdown: z.boolean(),
});

const RuleChangesSchema = z.object({
  watched: z.boolean(), reason: z.string().nullable(),
  changes30d: z.number(), changes90d: z.number(), adverse30d: z.number(), adverse90d: z.number(),
  favourable90d: z.number(), neutral90d: z.number(), lastChangeAt: z.string().nullable(),
  events: z.array(z.object({ date: z.string(), topic: z.string(), impact: z.enum(['adverse', 'favourable', 'neutral']), rows: z.number(), summary: z.string(), source: z.string() })).optional(),
});

const TreasurySchema = z.object({
  status: z.enum(['ok', 'not_available', 'pending']), kind: z.enum(['wallets', 'rise', 'flow', 'none']), reason: z.string().nullable(),
  balanceUsd: num, asOf: z.string().nullable(), change30dPct: num, change90dPct: num, avgDailyPayoutsUsd30d: num,
  rise: z.object({ fundingStyle: z.object({ code: z.string(), text: z.string() }) }).passthrough().nullable(),
  published: z.object({ label: z.string(), usd: num, asOf: z.string().nullable(), page: z.string() }).nullable(),
}).passthrough();

export const FirmHealthSchema = z.object({
  slug: z.string(), name: z.string(), computedAt: z.string(),
  flags: z.array(z.enum(['quiet', 'slowdown', 'adverse_rule_changes'])),
  treasury: TreasurySchema, cadence: CadenceSchema, ruleChanges: RuleChangesSchema,
});
export type FirmHealth = z.infer<typeof FirmHealthSchema>;

/** Output of firm_health (and the health part of firm_profile). */
export const HealthOutSchema = z.object({
  computedAt: z.string(),
  flags: z.array(z.enum(['quiet', 'slowdown', 'adverse_rule_changes'])).describe('Warning signs: quiet = no payout for over twice the usual gap (48 h minimum); slowdown = payouts in the last 7 days 40% or more below the 4-week weekly average, with at least 4 weekdays down 50% or more; adverse_rule_changes = 2+ rule changes worse for traders in 90 days'),
  warnings: z.array(z.string()).describe('The flags in plain words'),
  cadence: CadenceSchema,
  ruleChanges: RuleChangesSchema,
  treasury: z.object({
    status: z.string(), kind: z.string(), reason: z.string().nullable(), balanceUsd: num, asOf: z.string().nullable(),
    change30dPct: num, change90dPct: num, avgDailyPayoutsUsd30d: num, fundingStyle: z.string().nullable(),
    published: z.object({ label: z.string(), usd: num, asOf: z.string().nullable(), page: z.string() }).nullable(),
  }),
});
export type HealthOut = z.infer<typeof HealthOutSchema>;

const span = (h: number | null) => (h === null ? 'n/a' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`);

export function healthOut(h: FirmHealth): HealthOut {
  const c = h.cadence;
  const warnings = h.flags.map((f) => f === 'quiet'
    ? `No payout for ${span(c.hoursSinceLast)}; the usual gap is ${span(c.usualGapHours)}.`
    : f === 'slowdown'
      ? `Payouts in the last 7 days are ${c.payoutsChangePct ?? 'n/a'}% against the 4-week baseline.`
      : `${h.ruleChanges.adverse90d} rule changes worse for traders in the last 90 days.`);
  const t = h.treasury;
  return {
    computedAt: h.computedAt, flags: h.flags, warnings,
    cadence: { status: c.status, reason: c.reason, lastPayoutAt: c.lastPayoutAt, measuredTo: c.measuredTo, hoursSinceLast: c.hoursSinceLast, usualGapHours: c.usualGapHours,
      quiet: c.quiet, last7d: c.last7d, baseline7d: c.baseline7d, payoutsChangePct: c.payoutsChangePct, paidChangePct: c.paidChangePct, weekdaysDown: c.weekdaysDown, slowdown: c.slowdown },
    ruleChanges: { ...h.ruleChanges, ...(h.ruleChanges.events ? { events: h.ruleChanges.events.slice(0, 5) } : {}) },
    treasury: {
      status: t.status, kind: t.kind, reason: t.reason, balanceUsd: t.balanceUsd, asOf: t.asOf, change30dPct: t.change30dPct, change90dPct: t.change90dPct,
      avgDailyPayoutsUsd30d: t.avgDailyPayoutsUsd30d, fundingStyle: t.rise?.fundingStyle.text ?? null, published: t.published,
    },
  };
}

/** One line for a tool summary. */
export function healthLine(name: string, h: HealthOut): string {
  const c = h.cadence;
  const pace = c.status === 'ok'
    ? `${c.last7d.payouts} payouts ($${Math.round(c.last7d.paidUsd).toLocaleString('en-US')}) in the last 7 days${c.payoutsChangePct !== null ? `, ${c.payoutsChangePct > 0 ? '+' : ''}${c.payoutsChangePct}% against the baseline` : ''}; last payout ${c.lastPayoutAt ?? 'n/a'}`
    : `payout pace not available${c.reason ? ` (${c.reason})` : ''}`;
  return `${name}: ${h.flags.length ? `${h.flags.length} warning sign(s): ${h.warnings.join(' ')}` : 'no warning signs'}. ${pace}.`;
}
