// find_accounts, deals, launches, firm_profile, firm_health and rank_firms: pure helpers and the tools against the fake API.
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dealResults, findAccounts, marketsOf, type AccountRow, type Deal, type DealCode, type ListsData } from '../src/catalog.ts';
import { affiliateInfo } from '../src/affiliates-shared.ts';
import type { OfferSource } from '../src/offers.ts';
import { TOOL_NAMES } from '../src/tools.ts';
import { startFakeApi, type FakeApi } from './fake-api.ts';
import * as fx from './fixtures.ts';
import { call, errorOf, inMemoryClient } from './helpers.ts';

const SITE = 'https://fundedlytics.com';
const HELD = { status: 'held' as const, at: '2026-12-06T10:00:00Z', source: 'https://tradeify.example/rules', quotes: {} };
const VERIFIED = { status: 'verified' as const, at: '2026-12-06T09:00:00Z', source: 'https://phidias.example/rules', quotes: { priceUsd: '$120' } };
const NOW = Date.parse('2026-12-02T12:00:00Z');

const row = (o: Partial<AccountRow> & Pick<AccountRow, 'slug' | 'firm' | 'plan' | 'size' | 'price'>): AccountRow => ({
  id: `${o.slug}~${o.plan}`, category: 'futures', monthly: false, steps: 1, target: [6], daily: null, dailyType: 'none', max: 4, maxType: 'eod-trailing',
  room: Math.round(o.size * 0.04), perK: o.price === null ? null : Math.round((o.price / (o.size * 0.04)) * 100_000) / 100, minDays: 1, consistency: null,
  split: 90, cadence: 'daily', first: 5, paid30d: 480_200.25, source: `https://${o.slug}.example/rules`, checked: '2026-12-01', href: `/rules/${o.slug}`, ...o,
});

const ROWS: AccountRow[] = [
  row({ slug: 'tradeify', firm: 'Tradeify', plan: '50K Growth', size: 50_000, price: 99 }),
  row({ slug: 'tradeify', firm: 'Tradeify', plan: '100K Growth', size: 100_000, price: 179 }),
  row({ slug: 'tradeify', firm: 'Tradeify', plan: '50K Select', size: 50_000, price: 159 }),
  row({ slug: 'phidias', firm: 'Phidias', plan: '50K Static', size: 50_000, price: 120, maxType: 'static', max: 3, split: 80, paid30d: 150_000 }),
  row({ slug: 'cryptofirm', firm: 'Crypto Firm', plan: '10K Instant', size: 10_000, price: 89, steps: 0, target: [], category: 'crypto', paid30d: null, href: null }),
];

const deal = (o: Partial<Deal> & Pick<Deal, 'id' | 'firm' | 'name' | 'title'>): Deal => ({
  kind: 'code', pctMax: null, code: null, appliesTo: '', start: null, end: null, source: `https://${o.firm}.example/`, sourceKind: 'site', origin: 'curated',
  firstSeen: '2026-11-25', lastSeen: '2026-12-02', status: 'active', endedOn: null, endingSoon: false, isNew: false, assetClass: 'futures',
  checkedAt: '2026-12-02T06:00:00Z', emailSeenAt: null, ...o,
});

const DEALS: Deal[] = [
  deal({ id: 'tradeify-growth-30', firm: 'tradeify', name: 'Tradeify', title: '30% off Growth accounts with code GROW30', pctMax: 30, code: 'GROW30', appliesTo: 'Growth evaluations', end: '2026-12-03', endingSoon: true }),
  deal({ id: 'phidias-bf', firm: 'phidias', name: 'Phidias', title: 'Up to 20% off all challenges', kind: 'sitewide', pctMax: 20, appliesTo: 'All challenges', end: '2026-12-31' }),
  deal({ id: 'phidias-reset', firm: 'phidias', name: 'Phidias', title: 'Free reset', kind: 'free-reset', pctMax: null, appliesTo: 'Resets' }),
];

const CONDITIONS = [
  { slug: 'tradeify', name: 'Tradeify', checkedAt: '2026-12-01', assetClasses: ['futures'], platforms: ['Tradovate', 'NinjaTrader'] },
  { slug: 'phidias', name: 'Phidias', checkedAt: '2026-12-01', assetClasses: ['futures', 'stocks'], platforms: ['Rithmic'] },
];

const OUR_CODES: DealCode[] = [{ slug: 'tradeify', code: 'FUNDED', discountPct: null, discountText: '', terms: 'All accounts', expires: null, checkedAt: '2026-12-01', firmDisclosure: null }];

const testOffers: OfferSource = {
  offer: () => null,
  affiliate: (slug) => affiliateInfo(null, slug, 'mcp', NOW, SITE),
  dealCodes: () => OUR_CODES,
};

const LISTS: ListsData = {
  generatedAt: '2026-12-02T12:00:00.000Z',
  best: {
    path: '/best-prop-firms', basis: 'Out of 100: verified payouts in the last 30 days (20), ...', checksComputedAt: '2026-12-02T03:00:00Z',
    ranked: [
      { rank: 1, slug: 'tradeify', name: 'Tradeify', category: 'futures', markets: ['futures'], score: 81, parts: { paid: 14, traders: 12, checks: 22, pnl: 5, speed: 15, stability: 13 }, verdict: 'reliable', verdictText: 'Pays reliably', paid30d: 480_200.25, payouts30d: 820, wallets30d: 640 },
      { rank: 2, slug: 'phidias', name: 'Phidias', category: 'futures', markets: ['futures', 'stocks'], score: 70, parts: { paid: 12, traders: 10, checks: 20, pnl: 5, speed: 11, stability: 12 }, verdict: 'mixed', verdictText: 'Mixed signals', paid30d: 150_000, payouts30d: 260, wallets30d: 220 },
    ],
    unranked: [{ slug: 'offchainfx', name: 'OffChain FX', category: 'forex', markets: ['forex'], reason: 'has no payout wallet we can verify' }],
  },
  lists: [
    { kind: 'cheapest', path: '/cheapest-prop-firms', title: 'Cheapest prop firms', basis: 'Every account with a published price.', sortNote: 'By list price, then account size.', firmsTracked: 3,
      entries: [{ rank: 1, count: 1, markets: ['crypto'], row: ROWS[4]! }, { rank: 2, count: 3, markets: ['futures'], row: ROWS[0]! }, { rank: 3, count: 1, markets: ['futures', 'stocks'], row: ROWS[3]! }] },
    { kind: 'instant-funding', path: '/instant-funding-prop-firms', title: 'Instant funding prop firms', basis: 'Accounts with no evaluation step.', sortNote: 'By price.', firmsTracked: 3,
      entries: [{ rank: 1, count: 1, markets: ['crypto'], row: ROWS[4]! }] },
    { kind: 'static-drawdown', path: '/static-drawdown-prop-firms', title: 'Prop firms with static drawdown', basis: 'Static max loss.', sortNote: 'By price.', firmsTracked: 3,
      entries: [{ rank: 1, count: 1, markets: ['futures', 'stocks'], row: ROWS[3]! }] },
    { kind: 'fastest-payout', path: '/fastest-payout-prop-firms', title: 'Fastest payout prop firms', basis: 'First-payout wait.', sortNote: 'By wait.', firmsTracked: 3,
      entries: [{ rank: 1, count: 3, markets: ['futures'], row: ROWS[0]! }] },
  ],
};

const HEALTH = {
  slug: 'tradeify', name: 'Tradeify', computedAt: '2026-12-02T11:00:00Z', flags: ['quiet'],
  treasury: { status: 'ok', kind: 'rise', reason: null, balanceUsd: 250_000, asOf: '2026-12-02', addresses: [], unindexed: [], change30dPct: -5, change90dPct: 10,
    avgDailyPayoutsUsd30d: 16_000, runwayDays: 15.6, rise: { balanceUsd: 250_000, asOf: '2026-12-02', topUps: {}, holdsDays: 15, fundingStyle: { code: 'tops_up_regularly', text: 'Tops up regularly' } }, flow: null, published: null },
  cadence: { status: 'ok', reason: null, lastPayoutAt: '2026-11-29T10:00:00Z', measuredTo: '2026-12-02T11:00:00Z', hoursSinceLast: 73, usualGapHours: 2, quiet: true,
    last7d: { payouts: 150, paidUsd: 60_000 }, baseline7d: { payouts: 200, paidUsd: 80_000 }, payoutsChangePct: -25, paidChangePct: -25, weekdaysDown: 2, slowdown: false,
    series: [{ day: '2026-12-01', payouts: 1, paidUsd: 100 }] },
  ruleChanges: { watched: true, reason: null, changes30d: 1, changes90d: 2, adverse30d: 0, adverse90d: 1, favourable90d: 1, neutral90d: 0, lastChangeAt: '2026-11-20' },
};

const LAUNCHES = [{
  id: 'tradeify-select-2026-12-01', firm: 'tradeify', name: 'Tradeify', title: 'Select Flex', kind: 'plan', sizes: [50_000], priceMin: 159, priceMax: null,
  targetPct: 6, maxLossPct: 4, dailyLossPct: null, splitPct: 90, summary: 'New one-step plan.', date: '2026-12-01', source: 'https://tradeify.example/select',
  origin: 'curated', sourceKind: 'announcement', assetClass: 'futures', isNew: true,
}];

describe('catalog helpers', () => {
  it('marketsOf uses asset classes, else the category (multi = forex)', () => {
    expect(marketsOf(['futures', 'stocks', 'options'], 'futures')).toEqual(['futures', 'stocks']);
    expect(marketsOf(undefined, 'multi')).toEqual(['forex']);
    expect(marketsOf([], 'crypto')).toEqual(['crypto']);
  });

  it('findAccounts filters, prices deals and sorts', () => {
    const all = findAccounts(ROWS, DEALS, CONDITIONS, {}, SITE);
    expect(all.total).toBe(5);
    expect(all.results.map((r) => r.listPrice)).toEqual([89, 99, 120, 159, 179]);
    const g = all.results.find((r) => r.plan === '50K Growth')!;
    expect(g.deal).toMatchObject({ price: 69.3, pctOff: 30, code: 'GROW30', upTo: false });
    expect(g.effectivePrice).toBe(69.3);
    expect(g.pricePer1kSize).toBe(1.98);
    expect(g.page).toBe(`${SITE}/rules/tradeify`);
    // "Growth" deal does not cover Select; the phidias sitewide "up to" deal covers its plan.
    expect(all.results.find((r) => r.plan === '50K Select')!.deal).toBeNull();
    expect(all.results.find((r) => r.firm === 'phidias')!.deal).toMatchObject({ price: 96, upTo: true });

    expect(findAccounts(ROWS, DEALS, CONDITIONS, { sort: 'effective_price' }, SITE).results.map((r) => r.effectivePrice)).toEqual([69.3, 89, 96, 125.3, 159]);
    expect(findAccounts(ROWS, DEALS, CONDITIONS, { steps: 'instant' }, SITE).results.map((r) => r.firm)).toEqual(['cryptofirm']);
    expect(findAccounts(ROWS, DEALS, CONDITIONS, { market: 'stocks' }, SITE).results.map((r) => r.firm)).toEqual(['phidias']);
    expect(findAccounts(ROWS, DEALS, CONDITIONS, { platform: 'ninja' }, SITE).total).toBe(3);
    expect(findAccounts(ROWS, DEALS, CONDITIONS, { drawdown: 'static' }, SITE).total).toBe(1);
    expect(findAccounts(ROWS, DEALS, CONDITIONS, { hasDeal: true }, SITE).total).toBe(3);
    expect(findAccounts(ROWS, DEALS, CONDITIONS, { maxPrice: 90 }, SITE).results.map((r) => r.plan)).toEqual(['10K Instant', '50K Growth']);
    expect(findAccounts(ROWS, DEALS, CONDITIONS, { minSize: 60_000, minSplit: 85 }, SITE).results.map((r) => r.plan)).toEqual(['100K Growth']);
  });

  it('findAccounts: held rows lose every figure, never match a value filter and sort last; others are marked', () => {
    const rows = ROWS.map((r) => (r.plan === '50K Growth' ? { ...r, verify: HELD } : r.slug === 'phidias' ? { ...r, verify: VERIFIED } : r));
    const all = findAccounts(rows, DEALS, CONDITIONS, {}, SITE);
    expect(all.total).toBe(5);
    const held = all.results.at(-1)!;
    expect(held).toMatchObject({
      plan: '50K Growth', size: 50_000, verified: 'held', checked_at: HELD.at, note: expect.stringMatching(/held for re-check/),
      listPrice: null, deal: null, effectivePrice: null, pricePer1kSize: null, pricePer1kMaxLoss: null, targetsPct: [], dailyLossPct: null,
      maxLossPct: null, maxLossType: null, maxLossUsd: null, splitPct: null, payoutCadence: null, firstPayoutDays: null, minDays: null, consistencyPct: null,
    });
    expect(all.results.find((r) => r.firm === 'phidias')).toMatchObject({ verified: 'verified', checked_at: VERIFIED.at, listPrice: 120 });
    expect(all.results.find((r) => r.firm === 'phidias')).not.toHaveProperty('note');
    const plain = all.results.find((r) => r.plan === '100K Growth')!;
    expect(plain.verified).toBe('unverified');
    expect(plain).not.toHaveProperty('checked_at');
    expect(findAccounts(rows, DEALS, CONDITIONS, { maxPrice: 90 }, SITE).results.map((r) => r.plan)).toEqual(['10K Instant']);
    expect(findAccounts(rows, DEALS, CONDITIONS, { minSplit: 85, firm: 'tradeify' }, SITE).results.map((r) => r.plan)).not.toContain('50K Growth');
    expect(findAccounts(rows, DEALS, CONDITIONS, { drawdown: 'eod-trailing' }, SITE).results.map((r) => r.plan)).not.toContain('50K Growth');
  });

  it('findAccounts never applies a held deal', () => {
    const deals = DEALS.map((d) => (d.id === 'tradeify-growth-30' ? { ...d, verify: HELD } : d));
    const g = findAccounts(ROWS, deals, CONDITIONS, { firm: 'tradeify' }, SITE).results.find((r) => r.plan === '50K Growth')!;
    expect(g.deal).toBeNull();
    expect(g.effectivePrice).toBe(99);
    const ok = findAccounts(ROWS, DEALS, CONDITIONS, { firm: 'phidias' }, SITE).results[0]!;
    expect(ok.deal).toMatchObject({ pctOff: 20, verified: 'unverified' });
  });

  it('dealResults: a held deal keeps its firm, dates and source but no percentage, code or wording', () => {
    const deals = DEALS.map((d) => (d.id === 'tradeify-growth-30' ? { ...d, verify: HELD } : d));
    const r = dealResults(deals, OUR_CODES, new Map(), CONDITIONS, {}, NOW);
    expect(r.results[0]).toEqual(expect.objectContaining({
      id: 'tradeify-growth-30', title: 'Tradeify deal, held for re-check', discountPct: null, upTo: false, code: null, appliesTo: null,
      end: '2026-12-03', sourceUrl: 'https://tradeify.example/', verified: 'held', checked_at: HELD.at, note: expect.stringMatching(/held for re-check/),
    }));
    expect(JSON.stringify(r.results[0])).not.toMatch(/GROW30|30%/);
    expect(r.results.find((d) => d.id === 'phidias-bf')).toMatchObject({ discountPct: 20, verified: 'unverified' });
    expect(dealResults(deals, [], new Map(), CONDITIONS, { minDiscountPct: 1 }, NOW).results.map((d) => d.id)).toEqual(['phidias-bf']);
  });

  it('dealResults lists firm deals and our codes, ends soonest first, with filters', () => {
    const r = dealResults(DEALS, OUR_CODES, new Map([['tradeify', 'Tradeify']]), CONDITIONS, {}, NOW);
    expect(r.results.map((d) => d.id)).toEqual(['tradeify-growth-30', 'phidias-bf', 'phidias-reset', 'ours-tradeify']);
    const ours = r.results.at(-1)!;
    expect(ours).toMatchObject({ ours: true, source: 'affiliate', code: 'FUNDED', title: 'Our code, entered at checkout', discountPct: null, firmName: 'Tradeify' });
    expect(dealResults(DEALS, OUR_CODES, new Map(), CONDITIONS, { minDiscountPct: 25 }, NOW).results.map((d) => d.id)).toEqual(['tradeify-growth-30']);
    expect(dealResults(DEALS, OUR_CODES, new Map(), CONDITIONS, { endingSoon: true }, NOW).results.map((d) => d.id)).toEqual(['tradeify-growth-30']);
    expect(dealResults(DEALS, OUR_CODES, new Map(), CONDITIONS, { market: 'stocks' }, NOW).results.every((d) => d.firm === 'phidias')).toBe(true);
  });
});

// ---------- tools against the fake API ----------

let fake: FakeApi;
let client: Client;
let close: () => Promise<void>;
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

beforeAll(async () => {
  fake = await startFakeApi();
  ({ client, close } = await inMemoryClient({ apiUrl: fake.url, appUrl: fake.url, siteUrl: SITE, apiKey: 'test-key', offers: testOffers }));
});
let dirClient: { client: Client; close: () => Promise<void> };
beforeAll(async () => { dirClient = await inMemoryClient({ apiUrl: fake.url, appUrl: fake.url, siteUrl: SITE, apiKey: 'fl_oat_x', offers: testOffers, directory: true }); });
afterAll(async () => { await dirClient.close(); await close(); await fake.close(); });
beforeEach(() => {
  fake.requests.length = 0;
  fake.overrides.clear();
  fake.overrides.set('/accounts/data', (_q, res) => json(res, 200, { rows: ROWS, conduct: {} }));
  fake.overrides.set('/best-prop-firms/data', (_q, res) => json(res, 200, LISTS));
  fake.overrides.set('/api/deals', (req, res) => {
    const firm = new URL(req.url ?? '/', 'http://x').searchParams.get('firm');
    json(res, 200, DEALS.filter((d) => !firm || d.firm === firm));
  });
  fake.overrides.set('/api/conditions', (_q, res) => json(res, 200, CONDITIONS));
  fake.overrides.set('/api/launches', (_q, res) => json(res, 200, LAUNCHES));
  fake.overrides.set('/api/firms/tradeify/health', (_q, res) => json(res, 200, HEALTH));
});

describe('data tools', () => {
  it('every tool is annotated read-only, closed-world and not destructive', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, openWorldHint: false, destructiveHint: false });
    for (const t of tools) expect(t.annotations?.title, t.name).toBe(t.title);
  });

  it('find_accounts searches the site accounts table with deals, without sending the key to the site', async () => {
    const { data, text } = await call(client, 'find_accounts', { market: 'futures', sort: 'effective_price', limit: 2 });
    expect(data!.total).toBe(4);
    expect(data!.accounts.map((a: any) => a.plan)).toEqual(['50K Growth', '50K Static']);
    expect(data!.accounts[0]).toMatchObject({ listPrice: 99, effectivePrice: 69.3, source: 'https://tradeify.example/rules', lastChecked: '2026-12-01', platforms: ['Tradovate', 'NinjaTrader'] });
    expect(data!.affiliates.tradeify.url).toBe(`${SITE}/go/tradeify?src=mcp`);
    expect(text).toMatch(/30% off: \$69\.3/);
    const siteReq = fake.requests.find((r) => r.path === '/accounts/data')!;
    expect(siteReq.apiKey).toBeUndefined();
    expect(fake.requests.find((r) => r.path === '/api/deals')!.apiKey).toBe('test-key');
  });

  it('find_accounts: unknown firm and bad size range are clear errors; missing deals are listed, not fatal', async () => {
    expect(errorOf((await call(client, 'find_accounts', { firm: 'nope' })).text).code).toBe('not_found');
    expect(errorOf((await call(client, 'find_accounts', { minSize: 100_000, maxSize: 50_000 })).text).code).toBe('bad_request');
    fake.overrides.set('/api/deals', (_q, res) => json(res, 500, { error: 'boom' }));
    const { data } = await call(client, 'find_accounts', {});
    expect(data!.total).toBe(5);
    expect(data!.missing).toEqual(['deals: upstream_error']);
    expect(data!.accounts.every((a: any) => a.deal === null)).toBe(true);
  });

  it('find_accounts: held rows come back with null figures and a note, unverified rows keep values marked', async () => {
    fake.overrides.set('/accounts/data', (_q, res) => json(res, 200, { rows: ROWS.map((r) => (r.plan === '50K Growth' ? { ...r, verify: HELD } : r)), conduct: {} }));
    const { data, text } = await call(client, 'find_accounts', { firm: 'tradeify' });
    const held = data!.accounts.find((a: any) => a.plan === '50K Growth');
    expect(held).toMatchObject({ verified: 'held', checked_at: HELD.at, listPrice: null, effectivePrice: null, deal: null, splitPct: null });
    expect(held.note).toMatch(/held for re-check/);
    expect(data!.accounts.find((a: any) => a.plan === '100K Growth')).toMatchObject({ verified: 'unverified', listPrice: 179, deal: { verified: 'unverified' } });
    expect(text).toMatch(/Checks: 0 verified, 2 unverified, 1 held \(figures withheld\)\./);
    expect(text.split('\n')[0]).not.toMatch(/\$99\b/);
  });

  it('deals: a held deal has no percentage or code in the output or the summary', async () => {
    fake.overrides.set('/api/deals', (_q, res) => json(res, 200, DEALS.map((d) => (d.id === 'tradeify-growth-30' ? { ...d, verify: HELD } : d))));
    const { data, text } = await call(client, 'deals', {});
    expect(data!.deals[0]).toMatchObject({ id: 'tradeify-growth-30', verified: 'held', discountPct: null, code: null });
    expect(text).not.toMatch(/GROW30|30% off/);
    expect(data!.deals.find((d: any) => d.id === 'ours-tradeify').verified).toBe('unverified');
  });

  it('deals returns firm deals and our codes with the site disclosure', async () => {
    const { data, text } = await call(client, 'deals', {});
    expect(data!.deals.map((d: any) => d.id)).toEqual(['tradeify-growth-30', 'phidias-bf', 'phidias-reset', 'ours-tradeify']);
    expect(data!.deals[3]).toMatchObject({ ours: true, code: 'FUNDED', link: `${SITE}/go/tradeify?src=mcp` });
    expect(data!.disclosure).toMatch(/^Deals that say "our code" use our affiliate code and pay us a commission\./);
    expect(text).toMatch(/earns us nothing/);
    const firmOnly = await call(client, 'deals', { firm: 'phidias', minDiscountPct: 10 });
    expect(firmOnly.data!.deals.map((d: any) => d.id)).toEqual(['phidias-bf']);
    expect(fake.requests.some((r) => r.path === '/api/deals' && r.query.firm === 'phidias')).toBe(true);
  });

  it('launches passes filters to the API and returns the feed', async () => {
    const { data } = await call(client, 'launches', { firm: 'tradeify', kind: 'plan', sinceDays: 7 });
    expect(data!.launches[0]).toMatchObject({ firm: 'tradeify', title: 'Select Flex', priceMin: 159, market: 'futures' });
    const q = fake.requests.find((r) => r.path === '/api/launches')!.query;
    expect(q).toMatchObject({ firm: 'tradeify', kind: 'plan', limit: '20' });
    expect(q.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('firm_profile joins stats, rules, health, deals and links; missing parts are listed', async () => {
    const { data, text } = await call(client, 'firm_profile', { firm: 'Tradeify' });
    expect(data!.stats.paid30d).toBe(480_200.25);
    expect(data!.rules).toMatchObject({ plans: 2, sizes: [50_000, 100_000], priceMin: 99, priceMax: 179, lastChange: { date: '2026-11-20' } });
    expect(data!.health.flags).toEqual(['quiet']);
    expect(data!.health.treasury).not.toHaveProperty('runwayDays');
    expect(data!.deals.map((d: any) => d.id)).toEqual(['tradeify-growth-30', 'ours-tradeify']);
    expect(data!.links).toMatchObject({ healthPage: `${SITE}/firms/tradeify/health`, website: `${SITE}/go/tradeify?src=mcp` });
    expect(data!.missing).toEqual([]);
    expect(text).toMatch(/1 warning sign/);
    const p = await call(client, 'firm_profile', { firm: 'phidias' });
    expect(p.data!.health).toBeNull();
    expect(p.data!.missing).toEqual(['health: not_found']);
    expect(errorOf((await call(client, 'firm_profile', { firm: 'nope' })).text).code).toBe('not_found');
  });

  it('firm_profile counts plan checks and leaves held plans out of the price range', async () => {
    fake.overrides.set('/accounts/data', (_q, res) => json(res, 200, { rows: ROWS.map((r) => (r.plan === '50K Growth' ? { ...r, verify: HELD } : r)), conduct: {} }));
    const { data, text } = await call(client, 'firm_profile', { firm: 'tradeify' });
    expect(data!.rules).toMatchObject({ plans: 2, priceMin: 179, priceMax: 179, checks: { verified: 0, unverified: 1, held: 1 } });
    expect(data!.rules.lastChange).toBeNull();
    expect(text).toMatch(/2 plan\(s\) from \$179, rules read .* \(0 verified, 1 unverified, 1 held for re-check\)/);
    // 404 (a 5xx would fall back to the public site).
    fake.overrides.set('/accounts/data', (_q, res) => json(res, 404, { error: 'not_found' }));
    const down = await call(client, 'firm_profile', { firm: 'tradeify' });
    expect(down.data!.rules).toMatchObject({ priceMin: 99, checks: { unverified: 2, held: 0 } });
    expect(down.data!.missing).toEqual(['plan checks (plans shown as unverified): not_found']);
  });

  it('firm_health returns the warning signs in plain words, and a clear error while it is computed', async () => {
    const { data, text } = await call(client, 'firm_health', { firm: 'tradeify' });
    expect(data!.health.warnings[0]).toMatch(/No payout for 3 days; the usual gap is 2 h/);
    expect(data!.health.cadence).not.toHaveProperty('series');
    expect(text).toMatch(/^Tradeify: 1 warning sign/);
    fake.overrides.set('/api/firms/tradeify/health', (_q, res) => json(res, 503, { error: 'firm health is being computed, retry shortly' }));
    expect(errorOf((await call(client, 'firm_health', { firm: 'tradeify' })).text)).toMatchObject({ code: 'unavailable' });
  });

  it('rank_firms returns the site lists with their basis and a market filter', async () => {
    const best = await call(client, 'rank_firms', { kind: 'best', market: 'stocks' });
    expect(best.data!.firms).toEqual([expect.objectContaining({ rank: 2, slug: 'phidias', score: 70, verdict: 'Mixed signals' })]);
    expect(best.data!.basis).toMatch(/^Out of 100/);
    expect(best.data!.notRanked).toEqual([]);
    const cheap = await call(client, 'rank_firms', { kind: 'cheapest', limit: 2 });
    expect(cheap.data!.firms.map((f: any) => [f.rank, f.slug, f.account.listPrice])).toEqual([[1, 'cryptofirm', 89], [2, 'tradeify', 99]]);
    expect(cheap.data!.basis).toMatch(/published price/);
    expect(cheap.data!.sources[0].url).toBe(`${SITE}/cheapest-prop-firms`);
    const stat = await call(client, 'rank_firms', { kind: 'static_drawdown' });
    expect(stat.data!.firms[0].account.maxLossType).toBe('static');
    fake.overrides.set('/best-prop-firms/data', (_q, res) => json(res, 404, { error: 'not_found' }));
    expect(errorOf((await call(client, 'rank_firms', { kind: 'best' })).text).code).toBe('not_found');
  });
});

describe('verify status in ranked lists', () => {
  it('rank_firms leaves out a firm whose ranking account is held and marks the rest', async () => {
    const lists = { ...LISTS, lists: LISTS.lists.map((l) => l.kind !== 'cheapest' ? l : { ...l, entries: l.entries.map((e) => (e.row.slug === 'cryptofirm' ? { ...e, row: { ...e.row, verify: HELD } } : e.row.slug === 'phidias' ? { ...e, row: { ...e.row, verify: VERIFIED } } : e)) }) };
    fake.overrides.set('/best-prop-firms/data', (_q, res) => json(res, 200, lists));
    const { data, text } = await call(client, 'rank_firms', { kind: 'cheapest' });
    expect(data!.firms.map((f: any) => [f.slug, f.account.verified])).toEqual([['tradeify', 'unverified'], ['phidias', 'verified']]);
    expect(data!.firms[1].account.checked_at).toBe(VERIFIED.at);
    expect(data!.held).toBe(1);
    expect(data!.total).toBe(2);
    expect(text).toMatch(/1 firm\(s\) left out: value held for re-check/);
    expect(text).not.toMatch(/\$89/);
  });
});

describe('data tools on directory connections (OAuth)', () => {
  const banned = /affiliate|commission(?!s)|\/go\/|our code|FUNDED\b/i;
  it('deals lists firm-published deals only, with official links and no commission wording', async () => {
    const { data, text } = await call(dirClient.client, 'deals', {});
    expect(data!.deals.map((d: any) => d.id)).toEqual(['tradeify-growth-30', 'phidias-bf', 'phidias-reset']);
    expect(data!.disclosure).toMatch(/published by the firm itself/);
    for (const d of data!.deals) expect(d.link).toBe(`${SITE}/firms/${d.firm}`);
    expect(text).not.toMatch(banned);
    expect(JSON.stringify(data)).not.toMatch(banned);
  });

  it('find_accounts, rank_firms and firm_profile carry no affiliate fields', async () => {
    for (const [tool, args] of [['find_accounts', {}], ['rank_firms', { kind: 'best' }], ['rank_firms', { kind: 'cheapest' }], ['firm_profile', { firm: 'tradeify' }]] as const) {
      const r = await call(dirClient.client, tool, args);
      expect(r.result.isError, `${tool}: ${r.text.slice(0, 300)}`).toBeFalsy();
      expect(r.text, tool).not.toMatch(banned);
      expect(JSON.stringify(r.data), tool).not.toMatch(banned);
    }
  });

  it('the deals description does not mention our codes on directory connections', async () => {
    const { tools } = await dirClient.client.listTools();
    expect(tools.find((t) => t.name === 'deals')!.description).not.toMatch(/affiliate|ours=/i);
  });

  it('every tool description stays neutral with the verify sentence, and the price tools carry it', async () => {
    const { tools } = await dirClient.client.listTools();
    for (const t of tools) expect(t.description, t.name).not.toMatch(/affiliate|commission(?!s)|\/go\/|our code|[\u2013\u2014]/i);
    for (const name of ['find_accounts', 'deals', 'rules', 'compare_firms', 'firm_profile', 'rank_firms', 'payout_speed', 'check_rules', 'payout_calendar', 'cost_to_funded', 'execution_costs']) {
      expect(tools.find((t) => t.name === name)!.description, name).toMatch(/never quote a held value/);
    }
  });

  it('firm notes lose affiliate sentences on directory connections only; the rest of the note stays', async () => {
    const note = 'Pays through Rise. The same account can also pay affiliates or vendors, so figures are a floor. Confirmed by the firm.';
    fake.overrides.set('/api/firms/tradeify', (_q, res) => json(res, 200, { ...fx.firmDetails.tradeify, notes: note }));
    for (const [tool, args, pick] of [
      ['firm_stats', { firm: 'tradeify' }, (d: any) => d.firm.notes],
      ['compare_firms', { firms: ['tradeify', 'phidias'] }, (d: any) => d.firms[0].stats.notes],
    ] as const) {
      const dir = await call(dirClient.client, tool, args);
      expect(dir.result.isError, tool).toBeFalsy();
      expect(pick(dir.data), tool).toBe('Pays through Rise. Confirmed by the firm.');
      expect(dir.text, tool).not.toMatch(/affiliat/i);
      expect(pick((await call(client, tool, args)).data), tool).toBe(note);
    }
  });

  it('a held deal on a directory connection has no code either', async () => {
    fake.overrides.set('/api/deals', (_q, res) => json(res, 200, DEALS.map((d) => (d.id === 'tradeify-growth-30' ? { ...d, verify: HELD } : d))));
    const { data } = await call(dirClient.client, 'deals', {});
    expect(data!.deals[0]).toMatchObject({ verified: 'held', code: null, discountPct: null });
  });
});
