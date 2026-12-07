// Fixtures typed against the zod mirrors in src/schemas.ts (the public API contract).
import type { DailyPoint, FirmDetail, FirmRules, FirmStats, Payout, Summary } from '../src/schemas.ts';

/** A payout event on the /ws feed (the other event types are not used by the tests). */
interface FeedEvent { id: string; type: 'payout' | 'big_payout'; at: string; firm: string; url: string; payout: Payout }

export const WALLET_A = '0x1111111111111111111111111111111111111111';
export const WALLET_B = '0x2222222222222222222222222222222222222222';

const base = {
  paid7d: 0, paid30d: 0, paidAll: 0, payouts7d: 0, payouts30d: 0, payoutsAll: 0, wallets7d: 0, wallets30d: 0,
  median30d: null, largest30d: null, trend7dPct: null, since: null, lastPayoutAt: null,
};

export const firms: FirmStats[] = [
  {
    ...base, slug: 'tradeify', name: 'Tradeify', category: 'futures', verifiable: true, rail: 'Rise (RiseUSD on Arbitrum)',
    paid7d: 120_450.5, paid30d: 480_200.25, paidAll: 2_300_000, payouts7d: 210, payouts30d: 820, payoutsAll: 4100,
    wallets7d: 190, wallets30d: 640, median30d: 410.5, largest30d: 18_000, trend7dPct: 12.4, since: '2025-03-01', lastPayoutAt: '2026-12-01T11:58:00.000Z',
  },
  {
    ...base, slug: 'phidias', name: 'Phidias', category: 'futures', verifiable: true, rail: 'USDC direct',
    paid7d: 40_000, paid30d: 150_000, paidAll: 900_000, payouts7d: 70, payouts30d: 260, payoutsAll: 1500,
    wallets7d: 60, wallets30d: 220, median30d: 380, largest30d: 9_500, trend7dPct: -4.2, since: '2025-06-10', lastPayoutAt: '2026-12-01T10:12:00.000Z',
  },
  { ...base, slug: 'offchainfx', name: 'OffChain FX', category: 'forex', verifiable: false, rail: 'bank wire (not verifiable on-chain)' },
];

const statsBySlug = (slug: string) => firms.find((f) => f.slug === slug)!;

export const firmDetails: Record<string, FirmDetail> = {
  tradeify: {
    ...statsBySlug('tradeify'),
    website: 'https://tradeify.co', notes: 'Pays through Rise; RiseUSD transfers from the company account on Arbitrum.',
    sources: [{
      chain: 'arbitrum', address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', label: 'Rise company account', sinceDate: '2025-03-01',
      tokens: ['RiseUSD'], explorerUrl: 'https://arbiscan.io/address/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    }],
    sizeBuckets: [{ min: 0, max: 500, count: 500, total: 120_000 }, { min: 500, max: null, count: 320, total: 360_200.25 }],
    repeatPayeeRate30d: 0.21,
    weekday30d: [80_000, 70_000, 75_000, 90_000, 95_000, 40_000, 30_200.25],
  },
  phidias: {
    ...statsBySlug('phidias'),
    website: 'https://phidiaspropfirm.com', notes: 'USDC direct on Base.',
    sources: [{
      chain: 'base', address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', label: 'payout wallet', sinceDate: '2025-06-10',
      tokens: ['USDC'], explorerUrl: 'https://basescan.org/address/0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    }],
    sizeBuckets: [{ min: 0, max: null, count: 260, total: 150_000 }],
    repeatPayeeRate30d: 0.15,
    weekday30d: [20_000, 20_000, 25_000, 25_000, 30_000, 15_000, 15_000],
  },
  offchainfx: {
    ...statsBySlug('offchainfx'), website: 'https://example.com', notes: 'Pays by bank wire; nothing on-chain.',
    sources: [], sizeBuckets: [], repeatPayeeRate30d: null, weekday30d: [0, 0, 0, 0, 0, 0, 0],
  },
};

const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
function payout(id: number, firm: string, to: string, amount: number, at: string): Payout & { id: number } {
  const chain = firm === 'phidias' ? 'base' : 'arbitrum';
  const host = chain === 'base' ? 'basescan.org' : 'arbiscan.io';
  return { id, firm, chain, txHash: tx(id), logIndex: id % 7, at, to, token: chain === 'base' ? 'USDC' : 'RiseUSD', amount, explorerUrl: `https://${host}/tx/${tx(id)}` };
}

/** Oldest first, ids ascending (as GET /api/payouts/since returns them). */
export const payouts: Array<Payout & { id: number }> = [
  payout(101, 'tradeify', WALLET_A, 1250, '2026-11-28T09:00:00.000Z'),
  payout(102, 'phidias', WALLET_B, 600, '2026-11-29T12:00:00.000Z'),
  payout(103, 'tradeify', WALLET_B, 18_000, '2026-11-30T15:30:00.000Z'),
  payout(104, 'phidias', WALLET_A, 9_500, '2026-12-01T10:12:00.000Z'),
  payout(105, 'tradeify', WALLET_A, 320.75, '2026-12-01T11:58:00.000Z'),
];

export const summary: Summary = {
  updatedAt: '2026-12-01T12:00:00.000Z', firms: 3, paid7d: 160_450.5, paid30d: 630_200.25, paidAll: 3_200_000,
  payouts7d: 280, payouts30d: 1080, wallets7d: 240, wallets30d: 840,
};

export const daily: DailyPoint[] = [
  { day: '2026-11-29', paid: 15_000, payouts: 30, wallets: 28 },
  { day: '2026-11-30', paid: 21_000.5, payouts: 41, wallets: 37 },
  { day: '2026-12-01', paid: 9_000, payouts: 18, wallets: 18 },
];

export const rules: Record<string, FirmRules> = {
  tradeify: {
    slug: 'tradeify', name: 'Tradeify', checkedAt: '2026-12-01T06:00:00.000Z',
    plans: [
      {
        plan: '50K Growth', accountSize: 50_000, priceUsd: 99, steps: 1, profitTargetPct: [6], dailyLossPct: null, dailyLossType: 'none',
        maxLossPct: 4, maxLossType: 'eod-trailing', minDays: 1, consistencyPct: 40, profitSplitPct: 90, payoutCadence: 'daily',
        firstPayoutDays: 5, notes: '', source: 'https://tradeify.co/rules',
      },
      {
        plan: '100K Growth', accountSize: 100_000, priceUsd: 179, steps: 1, profitTargetPct: [6], dailyLossPct: null, dailyLossType: 'none',
        maxLossPct: 3.5, maxLossType: 'eod-trailing', minDays: 1, consistencyPct: 40, profitSplitPct: 90, payoutCadence: 'daily',
        firstPayoutDays: 5, notes: '', source: 'https://tradeify.co/rules',
      },
    ],
    changes: [{ date: '2026-11-20', firm: 'tradeify', field: '50K Growth.priceUsd', before: '109', after: '99', summary: '50K Growth price cut from $109 to $99', source: 'https://tradeify.co/rules' }],
  },
  phidias: {
    slug: 'phidias', name: 'Phidias', checkedAt: '2026-12-01T06:00:00.000Z',
    plans: [{
      plan: '50K Static', accountSize: 50_000, priceUsd: 120, steps: 1, profitTargetPct: [8], dailyLossPct: null, dailyLossType: 'none',
      maxLossPct: 3, maxLossType: 'static', minDays: null, consistencyPct: null, profitSplitPct: 80, payoutCadence: 'weekly',
      firstPayoutDays: 7, notes: '', source: 'https://phidiaspropfirm.com/rules',
    }],
    changes: [{ date: '2026-10-02', firm: 'phidias', field: '50K Static.profitSplitPct', before: '90', after: '80', summary: 'Split reduced to 80%', source: 'https://phidiaspropfirm.com/rules' }],
  },
};

export const ruleChanges = Object.values(rules).flatMap((r) => r.changes).sort((a, b) => b.date.localeCompare(a.date));

/** Feed events as the hub would emit them, ascending ids. */
export const feedEvents: FeedEvent[] = payouts.map((p) => ({
  id: String(p.id), type: p.amount >= 10_000 ? 'big_payout' : 'payout', at: p.at, firm: p.firm,
  url: `https://fundedlytics.com/firms/${p.firm}`, payout: p,
}));
