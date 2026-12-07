// Two-read proof per row (shared/types.ts RowVerify): /accounts/data, /api/deals and /api/conditions rows carry
// `verify`. Tools pass on a compact `verified` status (and `checked_at` once checked). A 'held' row's figures are
// nulled here so a held value never reaches a client as a number; 'unverified' values stay, marked.
import * as z from 'zod';
import type { RuleChange, RulePlan } from './schemas.ts';

export const VERIFY_STATUSES = ['verified', 'unverified', 'held'] as const;
export type VerifyStatus = (typeof VERIFY_STATUSES)[number];

/** Mirror of shared/types.ts RowVerify. Optional on source rows: a row without it is 'unverified'. */
export const RowVerifySchema = z.object({
  status: z.enum(VERIFY_STATUSES), at: z.string().nullable(), source: z.string().nullable(), quotes: z.record(z.string(), z.string()),
});
export type RowVerify = z.infer<typeof RowVerifySchema>;

/** Short note on held rows, in place of the figures. */
export const HELD_NOTE = 'Value held for re-check (two reads of the firm\'s page disagreed); do not quote it, see the firm\'s site.';

/** One sentence for tool descriptions (neutral; same on every connection). */
export const VERIFY_HINT = ' Rows carry `verified` (verified, unverified or held): say when a value is unverified, and never quote a held value (its figures are null).';

/** Output fields added to each row. */
export const verifyShape = {
  verified: z.enum(VERIFY_STATUSES).describe('verified = two reads of the firm\'s page agree; unverified = not checked yet, say so when quoting; held = reads disagree, figures nulled'),
  checked_at: z.string().optional().describe('When the check that set `verified` ran'),
  note: z.string().optional().describe('Held rows: why the figures are missing'),
};

export interface VerifyMark { verified: VerifyStatus; checked_at?: string; note?: string }

export const isHeld = (v: RowVerify | null | undefined): boolean => v?.status === 'held';

/** Compact status for one row; an unknown or missing proof is 'unverified'. */
export function mark(v: RowVerify | null | undefined): VerifyMark {
  const status: VerifyStatus = v && (VERIFY_STATUSES as readonly string[]).includes(v.status) ? v.status : 'unverified';
  return { verified: status, ...(v?.at ? { checked_at: v.at } : {}), ...(status === 'held' ? { note: HELD_NOTE } : {}) };
}

/** Counts per status, for summaries. */
export function tally(marks: ReadonlyArray<{ verified: VerifyStatus }>): Record<VerifyStatus, number> {
  const out: Record<VerifyStatus, number> = { verified: 0, unverified: 0, held: 0 };
  for (const m of marks) out[m.verified]++;
  return out;
}

/** " Checks: 3 verified, 17 unverified, 1 held." (empty when there are no rows). */
export function tallyLine(marks: ReadonlyArray<{ verified: VerifyStatus }>): string {
  if (!marks.length) return '';
  const t = tally(marks);
  return ` Checks: ${t.verified} verified, ${t.unverified} unverified${t.held ? `, ${t.held} held (figures withheld)` : ''}.`;
}

/** A rules plan with its figures removed: name, size, steps and source stay. */
export function holdPlan(p: RulePlan): RulePlan {
  return {
    ...p, priceUsd: null, profitTargetPct: [], dailyLossPct: null, dailyLossType: null, maxLossPct: null, maxLossType: null,
    minDays: null, consistencyPct: null, profitSplitPct: null, payoutCadence: null, firstPayoutDays: null, notes: '',
  };
}

/** Plan proofs of one firm from the /accounts rows (id "<slug>~<plan>"), by plan name. */
export function planProofs(rows: ReadonlyArray<{ slug: string; plan: string; verify?: RowVerify | undefined }> | null, slug: string): Map<string, RowVerify> {
  const out = new Map<string, RowVerify>();
  for (const r of rows ?? []) if (r.slug === slug && r.verify) out.set(r.plan, r.verify);
  return out;
}

/** Rules plans with `verified` added; held plans lose their figures. */
export function markPlans(plans: readonly RulePlan[], proofs: ReadonlyMap<string, RowVerify>): Array<RulePlan & VerifyMark> {
  return plans.map((p) => {
    const v = proofs.get(p.plan);
    return { ...(isHeld(v) ? holdPlan(p) : p), ...mark(v) };
  });
}

/**
 * Change-log entries of held plans left out (field "<plan>.<field>"): their "after" text is the held value itself.
 * The full dated log stays available through rule_changes.
 */
export function withoutHeldChanges<T extends Pick<RuleChange, 'field'>>(changes: readonly T[], plans: ReadonlyArray<{ plan: string; verified: VerifyStatus }>): T[] {
  const held = plans.filter((p) => p.verified === 'held').map((p) => `${p.plan}.`);
  return held.length ? changes.filter((c) => !held.some((h) => c.field.startsWith(h))) : [...changes];
}

/** Cross-firm change log without held plans' entries ("<firm>" + "<plan>.<field>"), from the /accounts rows. */
export function withoutHeldLog<T extends Pick<RuleChange, 'firm' | 'field'>>(changes: readonly T[], rows: ReadonlyArray<{ slug: string; plan: string; verify?: RowVerify | undefined }> | null): T[] {
  const held = (rows ?? []).filter((r) => isHeld(r.verify)).map((r) => `${r.slug}~${r.plan}.`);
  return held.length ? changes.filter((c) => !held.some((h) => `${c.firm}~${c.field}`.startsWith(h))) : [...changes];
}
