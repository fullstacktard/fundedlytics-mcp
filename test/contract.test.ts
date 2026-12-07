// The fixtures must parse with the zod schemas the server validates API responses with.
import { describe, expect, it } from 'vitest';
import * as S from '../src/schemas.ts';
import * as fx from './fixtures.ts';

describe('contract', () => {
  it('fixtures parse with the zod schemas', () => {
    expect(S.SummarySchema.parse(fx.summary)).toEqual(fx.summary);
    for (const f of fx.firms) S.FirmStatsSchema.parse(f);
    for (const d of Object.values(fx.firmDetails)) S.FirmDetailSchema.parse(d);
    for (const p of fx.payouts) S.PayoutWithIdSchema.parse(p);
    for (const r of Object.values(fx.rules)) S.FirmRulesSchema.parse(r);
    S.DailyPointSchema.array().parse(fx.daily);
  });
});
