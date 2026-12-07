// payout_speed, top_traders, firm_reviews, execution_costs, market_stats, glossary, reports against the fake API.
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startFakeApi, type FakeApi } from './fake-api.ts';
import { call, errorOf, inMemoryClient } from './helpers.ts';

const SITE = 'https://fundedlytics.com';
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

const row = (slug: string, firm: string, first: number | null, paid30d: number | null) => ({
  id: `${slug}~50K`, slug, firm, category: 'futures', plan: '50K', size: 50_000, price: 99, monthly: false, steps: 1, target: [6], daily: null, dailyType: 'none',
  max: 4, maxType: 'eod-trailing', room: 2000, perK: 49.5, minDays: 1, consistency: null, split: 90, cadence: 'daily', first, paid30d,
  source: `https://${slug}.example/rules`, checked: '2026-12-01', href: `/rules/${slug}`,
});

const LISTS = {
  generatedAt: '2026-12-02T12:00:00.000Z', best: null,
  lists: [{ kind: 'fastest-payout', path: '/fastest-payout-prop-firms', title: 'Fastest payout prop firms', basis: 'The first-payout wait the firm publishes.', sortNote: 'By wait.', firmsTracked: 2,
    entries: [{ rank: 1, count: 2, markets: ['futures'], row: row('tradeify', 'Tradeify', 0, 480_000) }, { rank: 2, count: 1, markets: ['crypto'], row: { ...row('cryptofirm', 'Crypto Firm', 3, null), category: 'crypto' } }] }],
};

const win = (window: string, wallets: number) => ({
  window, rank: 3, firmsPaying: 40,
  firm: wallets ? { paid: 480_000, payouts: 820, wallets, median: 410, repeat: { wallets, paid2: 160, paid5: 40, paid10: 8 }, top10: 0.42,
    largest: [{ txHash: '0xabc', at: '2026-12-01T10:00:00Z', to: '0x1111111111111111111111111111111111111111', token: 'USDC', amount: 18_000, explorerUrl: 'https://arbiscan.io/tx/0xabc' }] } : null,
});

const STATS = {
  d30: { generatedAt: '2026-12-02T12:00:00Z', from: '2026-11-02', to: '2026-12-02T12:00:00Z', paid: 1_000_000, payouts: 2000, wallets: 1500, median: 400, firmsPaying: 3,
    previous: { paid: 800_000, payouts: 1800, wallets: 1400, firmsPaying: 3 }, largest: { firm: 'tradeify', amount: 18_000, at: '2026-12-01T10:00:00Z', explorerUrl: 'https://arbiscan.io/tx/0xabc' } },
  d7: { generatedAt: '2026-12-02T12:00:00Z', from: '2026-11-25', to: '2026-12-02T12:00:00Z', paid: 250_000, payouts: 500, wallets: 450, median: 380, firmsPaying: 3, previous: { paid: 250_000, payouts: 480, wallets: 430, firmsPaying: 3 }, largest: null },
  firms: [
    { slug: 'phidias', name: 'Phidias', category: 'futures', paid: 300_000, payouts: 600, wallets: 500, prevPaid: 200_000 },
    { slug: 'tradeify', name: 'Tradeify', category: 'futures', paid: 600_000, payouts: 1200, wallets: 900, prevPaid: 500_000 },
    { slug: 'cryptofirm', name: 'Crypto Firm', category: 'crypto', paid: 100_000, payouts: 200, wallets: 100, prevPaid: null },
  ],
  byMarket: [{ market: 'futures', paid: 900_000, firms: 2 }, { market: 'crypto', paid: 100_000, firms: 1 }],
};

const GLOSSARY = { terms: [
  { slug: 'trailing-drawdown', term: 'Trailing drawdown', aka: ['trailing max loss'], short: 'A loss limit that moves up.', definition: 'A loss limit that follows your highest balance up.', path: '/glossary/trailing-drawdown', lists: [{ href: '/static-drawdown-prop-firms', label: 'Static drawdown' }], related: ['static-drawdown'] },
  { slug: 'consistency-rule', term: 'Consistency rule', aka: [], short: 'Caps the share of profit from one day.', definition: 'No single day may make more than a set share of the profit.', path: '/glossary/consistency-rule', lists: [], related: [] },
] };

const REPORTS = { author: 'Fundedlytics Data Desk', reports: [
  { slug: 'prop-firm-payouts-2026', kind: 'study', title: 'Prop firm payouts 2026', summary: 'What firms paid this year.', published: '2026-12-06', updated: '2026-12-06', path: '/reports/prop-firm-payouts-2026' },
  { slug: 'payout-ledger/2026-11', kind: 'monthly', title: 'The Payout Ledger: November 2026', summary: 'What prop firms paid traders on-chain in November.', published: '2026-12-06', updated: '2026-12-06', path: '/reports/payout-ledger/2026-11' },
] };

const EXECUTION = {
  firm: 'tradeify', minSample: 10,
  fills: { total: 12, reporters: 11, overallBps: { key: 'all', label: 'All fills', unit: 'bps', fills: 12, reporters: 11, median: 0.8, p90: 2.1 },
    byInstrument: [{ key: 'NQ', label: 'NQ', unit: 'ticks', fills: 12, reporters: 11, median: 1, p90: 3 }], bySession: [] },
  reports: { total: 7, sources: 4, byTopic: [{ topic: 'slippage', n: 2 }], monthly: [], statedSlippage: null, negativeShare: 0.5, recent: [], updatedAt: '2026-12-01' },
};

const CONDITIONS = {
  slug: 'tradeify', name: 'Tradeify', checkedAt: '2026-12-02', assetClasses: { value: ['futures'], source: null, checkedOn: null },
  platforms: { value: ['Tradovate', 'NinjaTrader'], source: 'https://tradeify.example/platforms', checkedOn: '2026-12-02' },
  execution: { value: 'simulated funded accounts', source: 'https://tradeify.example/sim', checkedOn: '2026-12-02' },
  slippage: { value: null, source: null, checkedOn: null, note: 'not published' },
  costs: [{ symbol: 'NQ', assetClass: 'futures', spread: 1, spreadUnit: 'ticks', spreadKind: 'exchange-min', commission: 5.76, commissionUnit: 'usd-contract-rt', source: 'https://tradeify.example/fees', checkedOn: '2026-12-02', note: 'spread is an assumption' }],
  derived: { mt4: false, mt5: false, mt5Eas: null, estimates: [{ symbol: 'NQ', assetClass: 'futures', asOf: '2026-12-01', example: '1 NQ contract', estBps: 0.2, costUsd: 10.76, notionalUsd: 550_360, formula: 'spread + commission', partial: false }], minEstBps: 0.2, us: 'allowed', bots: 'restricted' },
};

let fake: FakeApi;
let client: Client;
let close: () => Promise<void>;

beforeAll(async () => {
  fake = await startFakeApi();
  ({ client, close } = await inMemoryClient({ apiUrl: fake.url, appUrl: fake.url, hubUrl: fake.url, siteUrl: SITE, apiKey: 'test-key' }));
});
afterAll(async () => { await close(); await fake.close(); });
beforeEach(() => {
  fake.requests.length = 0;
  fake.overrides.clear();
  fake.overrides.set('/best-prop-firms/data', (_q, res) => json(res, 200, LISTS));
  fake.overrides.set('/firms/tradeify/traders/data', (_q, res) => json(res, 200, { firm: 'tradeify', windows: [win('7d', 0), win('30d', 640), win('90d', 900), win('all', 2000)] }));
  fake.overrides.set('/stats/data', (_q, res) => json(res, 200, STATS));
  fake.overrides.set('/glossary/data', (_q, res) => json(res, 200, GLOSSARY));
  fake.overrides.set('/reports/data', (_q, res) => json(res, 200, REPORTS));
  fake.overrides.set('/hub/trustpilot', (_q, res) => json(res, 200, { ratings: {
    tradeify: { url: 'https://www.trustpilot.com/review/tradeify.co', score: 4.7, reviews: 3000, asOf: '2026-12-06' },
    phidias: { url: 'https://www.trustpilot.com/review/phidias.example', score: 4.8, reviews: 900, asOf: '2026-12-05' },
  } }));
  fake.overrides.set('/hub/execution/firm/tradeify', (_q, res) => json(res, 200, EXECUTION));
  fake.overrides.set('/api/conditions/tradeify', (_q, res) => json(res, 200, CONDITIONS));
});

describe('more data tools', () => {
  it('payout_speed returns the fastest-payout list with its basis and a market filter', async () => {
    const { data, text } = await call(client, 'payout_speed', {});
    expect(data!.firms.map((f: any) => [f.rank, f.slug, f.firstPayoutDays])).toEqual([[1, 'tradeify', 0], [2, 'cryptofirm', 3]]);
    expect(data!.basis).toMatch(/first-payout wait/);
    expect(text).toMatch(/Tradeify \(no wait\)/);
    expect((await call(client, 'payout_speed', { market: 'crypto' })).data!.firms.map((f: any) => f.slug)).toEqual(['cryptofirm']);
  });

  it('payout_speed marks rows and leaves out a firm whose ranking row is held', async () => {
    const held = { status: 'held', at: '2026-12-06T10:00:00Z', source: 'https://tradeify.example/rules', quotes: {} };
    const verified = { status: 'verified', at: '2026-12-06T09:00:00Z', source: 'https://cryptofirm.example/rules', quotes: { firstPayoutDays: '3 days' } };
    const entries = LISTS.lists[0]!.entries;
    fake.overrides.set('/best-prop-firms/data', (_q, res) => json(res, 200, { ...LISTS, lists: [{ ...LISTS.lists[0], entries: [
      { ...entries[0], row: { ...entries[0]!.row, verify: held } }, { ...entries[1], row: { ...entries[1]!.row, verify: verified } }] }] }));
    const { data, text } = await call(client, 'payout_speed', {});
    expect(data!.firms.map((f: any) => [f.slug, f.verified, f.checked_at])).toEqual([['cryptofirm', 'verified', '2026-12-06T09:00:00Z']]);
    expect(data!.held).toBe(1);
    expect(text).toMatch(/1 firm\(s\) left out: value held for re-check/);
  });

  it('payout_speed rows without a proof are unverified', async () => {
    const { data, text } = await call(client, 'payout_speed', {});
    expect(data!.firms.every((f: any) => f.verified === 'unverified' && !('checked_at' in f))).toBe(true);
    expect(data).not.toHaveProperty('held');
    expect(text).toMatch(/Checks: 0 verified, 2 unverified\./);
  });

  it('execution_costs withholds the published cost figures when the conditions are held', async () => {
    fake.overrides.set('/api/conditions/tradeify', (_q, res) => json(res, 200, { ...CONDITIONS, verify: { status: 'held', at: '2026-12-06T10:00:00Z', source: null, quotes: {} } }));
    const { data, text } = await call(client, 'execution_costs', { firm: 'tradeify' });
    expect(data).toMatchObject({ verified: 'held', checked_at: '2026-12-06T10:00:00Z', note: expect.stringMatching(/held for re-check/) });
    expect(data!.publishedCosts[0]).toMatchObject({ symbol: 'NQ', spread: null, commission: null, note: null });
    expect(data!.estimates[0]).toMatchObject({ estBps: null, costUsd: null });
    expect(text).toMatch(/figures held for re-check \(held\)/);
    expect(text).not.toMatch(/0\.2 bps|5\.76/);
  });

  it('top_traders gives repeat payees, top 10% share and largest payouts by wallet', async () => {
    const { data } = await call(client, 'top_traders', { firm: 'Tradeify' });
    expect(data).toMatchObject({ window: '30d', traders: 640, payoutsPerTrader: 1.3, paidPerTraderUsd: 750, top10PctShare: 42, popularityRank: 3 });
    expect(data!.repeatPayees).toMatchObject({ paid2PlusPct: 25, paid5PlusPct: 6.3, paid10PlusPct: 1.3 });
    expect(data!.largestPayouts[0]).toMatchObject({ wallet: '0x1111111111111111111111111111111111111111', amount: 18_000 });
    expect(fake.requests.find((r) => r.path === '/firms/tradeify/traders/data')!.apiKey).toBeUndefined();
    expect(errorOf((await call(client, 'top_traders', { firm: 'tradeify', window: '7d' })).text).code).toBe('not_found');
  });

  it('firm_reviews returns Trustpilot readings, one firm or all, and says there is no trend', async () => {
    const all = await call(client, 'firm_reviews', { sort: 'score' });
    expect(all.data!.ratings.map((r: any) => r.slug)).toEqual(['phidias', 'tradeify']);
    expect(all.data!.ratings[1]).toMatchObject({ name: 'Tradeify', trustScore: 4.7, reviews: 3000, asOf: '2026-12-06' });
    expect(all.data!.note).toMatch(/no trend/);
    expect((await call(client, 'firm_reviews', { firm: 'tradeify' })).data!.count).toBe(1);
    expect(errorOf((await call(client, 'firm_reviews', { firm: 'offchainfx' })).text).code).toBe('not_found');
  });

  it('execution_costs joins published costs and self-reported fills; missing parts are listed', async () => {
    const { data, text } = await call(client, 'execution_costs', { firm: 'tradeify' });
    expect(data!.platforms.value).toEqual(['Tradovate', 'NinjaTrader']);
    expect(data!.publishedCosts[0]).toMatchObject({ symbol: 'NQ', commission: 5.76, note: 'spread is an assumption' });
    expect(data!.selfReportedFills).toMatchObject({ fills: 12, reporters: 11, overall: { median: 0.8, p90: 2.1 } });
    expect(data!.traderReports.total).toBe(7);
    expect(text).toMatch(/cheapest estimate 0\.2 bps on NQ/);
    expect(data!.verified).toBe('unverified');
    fake.overrides.set('/hub/execution/firm/tradeify', (_q, res) => json(res, 404, { error: 'not_found' }));
    const part = await call(client, 'execution_costs', { firm: 'tradeify' });
    expect(part.data!.selfReportedFills).toBeNull();
    expect(part.data!.missing).toEqual(['self-reported fills and trader reports: not_found']);
    expect(errorOf((await call(client, 'execution_costs', { firm: 'nope' })).text).code).toBe('not_found');
  });

  it('market_stats returns totals, changes and shares', async () => {
    const { data, text } = await call(client, 'market_stats', { limit: 2 });
    expect(data!.d30).toMatchObject({ paidUsd: 1_000_000, paidChangePct: 25, firmsPaying: 3 });
    expect(data!.d7.paidChangePct).toBe(0);
    expect(data!.shareByFirm).toEqual([
      { slug: 'tradeify', name: 'Tradeify', market: 'futures', paidUsd: 600_000, sharePct: 60, paidChangePct: 20 },
      { slug: 'phidias', name: 'Phidias', market: 'futures', paidUsd: 300_000, sharePct: 30, paidChangePct: 50 },
    ]);
    expect(data!.shareByMarket[0]).toMatchObject({ market: 'futures', sharePct: 90 });
    expect(text).toMatch(/\+25% on the 30 days before/);
    expect((await call(client, 'market_stats', { market: 'crypto' })).data!.shareByFirm.map((f: any) => f.slug)).toEqual(['cryptofirm']);
  });

  it('glossary looks up a term by name, slug or alternative name, or lists every term', async () => {
    const t = await call(client, 'glossary', { term: 'trailing max loss' });
    expect(t.data!.terms[0]).toMatchObject({ slug: 'trailing-drawdown', url: `${SITE}/glossary/trailing-drawdown` });
    expect(t.data!.terms[0].lists[0].url).toBe(`${SITE}/static-drawdown-prop-firms`);
    expect((await call(client, 'glossary', { term: 'consistency-rule' })).data!.terms[0].term).toBe('Consistency rule');
    expect((await call(client, 'glossary', {})).data!.count).toBe(2);
    expect(errorOf((await call(client, 'glossary', { term: 'martingale' })).text).message).toMatch(/not in the glossary/);
  });

  it('reports lists the latest reports with URLs, optionally by kind', async () => {
    const { data } = await call(client, 'reports', {});
    expect(data!.reports[0]).toMatchObject({ title: 'Prop firm payouts 2026', url: `${SITE}/reports/prop-firm-payouts-2026` });
    expect((await call(client, 'reports', { kind: 'monthly' })).data!.reports.map((r: any) => r.kind)).toEqual(['monthly']);
  });
});
