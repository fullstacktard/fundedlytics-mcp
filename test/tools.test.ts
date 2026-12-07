import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TOOL_NAMES } from '../src/tools.ts';
import { calcDeals, startFakeApi, type FakeApi } from './fake-api.ts';
import * as fx from './fixtures.ts';
import { call, errorOf, inMemoryClient } from './helpers.ts';

let api: FakeApi;
let client: Client;
let close: () => Promise<void>;
const SITE = 'https://fundedlytics.com';

beforeAll(async () => {
  api = await startFakeApi();
  // appUrl: the site JSON (/accounts/data, plan checks) comes from the fake too, never the real site.
  ({ client, close } = await inMemoryClient({ apiUrl: api.url, appUrl: api.url, siteUrl: SITE, apiKey: 'test-key' }));
});
afterAll(async () => { await close(); await api.close(); });
beforeEach(() => { api.requests.length = 0; api.overrides.clear(); calcDeals.length = 0; });
const reqTo = (path: string) => api.requests.find((r) => r.path === path)!;
const json = (res: import('node:http').ServerResponse, body: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const HELD = { status: 'held', at: '2026-12-06T10:00:00Z', source: 'https://tradeify.co/rules', quotes: {} };
const VERIFIED = { status: 'verified', at: '2026-12-06T09:00:00Z', source: 'https://tradeify.co/rules', quotes: { priceUsd: '$179' } };
/** /accounts/data with proofs for the given "<slug>~<plan>" ids (only the fields the plan checks read). */
const accountsWith = (proofs: Record<string, unknown>) => (_q: unknown, res: import('node:http').ServerResponse) => json(res, { rows: Object.entries(proofs).map(([id, verify]) => {
  const [slug, plan] = id.split('~');
  return { id, slug, firm: slug, category: 'futures', plan, size: 50_000, price: 1, monthly: false, steps: 1, target: [], daily: null, dailyType: null, max: null, maxType: null,
    room: null, perK: null, minDays: null, consistency: null, split: null, cadence: null, first: null, paid30d: null, source: 'x', checked: '2026-12-01', href: null, verify };
}) });

function expectSources(data: Record<string, any> | undefined, mustInclude: string[] = []) {
  expect(Array.isArray(data?.sources)).toBe(true);
  expect(data!.sources.length).toBeGreaterThan(0);
  const urls: string[] = data!.sources.map((s: { url: string }) => s.url);
  expect(urls.some((u) => u.startsWith(SITE))).toBe(true);
  for (const m of mustInclude) expect(urls).toContain(m);
}

describe('tool schemas', () => {
  it('lists exactly the documented tools with descriptions, input and output schemas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.description!.length, t.name).toBeGreaterThan(60);
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema?.type, t.name).toBe('object');
      expect(Object.keys(t.outputSchema!.properties ?? {}), t.name).toContain('sources');
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
    }
    const payouts = tools.find((t) => t.name === 'firm_payouts')!;
    expect(payouts.inputSchema.required).toEqual(['firm']);
    expect((payouts.inputSchema.properties as any).limit).toMatchObject({ type: 'integer', minimum: 1, maximum: 100 });
    const cmp = tools.find((t) => t.name === 'compare_firms')!;
    expect((cmp.inputSchema.properties as any).firms).toMatchObject({ type: 'array', minItems: 2, maxItems: 4 });
  });

  it('rejects invalid input', async () => {
    const r = await client.callTool({ name: 'firm_payouts', arguments: { firm: 'tradeify', limit: 1000 } }).catch((e: Error) => e);
    const msg = r instanceof Error ? r.message : JSON.stringify(r);
    expect(msg).toMatch(/limit|Input validation/i);
    const r2 = await client.callTool({ name: 'firm_stats', arguments: { firm: '../etc/passwd' } }).catch((e: Error) => e);
    expect(r2 instanceof Error ? r2.message : JSON.stringify(r2)).toMatch(/slug|Input validation/i);
  });

  it('lists and reads resources', async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(['fundedlytics://firms', 'fundedlytics://methodology']);
    const firms = await client.readResource({ uri: 'fundedlytics://firms' });
    expect(JSON.parse((firms.contents[0] as { text: string }).text)).toHaveLength(3);
    const m = await client.readResource({ uri: 'fundedlytics://methodology' });
    expect((m.contents[0] as { text: string }).text).toMatch(/off-chain/i);
    const one = await client.readResource({ uri: 'fundedlytics://firms/phidias' });
    expect(JSON.parse((one.contents[0] as { text: string }).text).name).toBe('Phidias');
  });
});

describe('tools against fake API', () => {
  it('list_firms filters and sorts, forwards API key', async () => {
    const { data, text } = await call(client, 'list_firms', { verifiableOnly: true, sortBy: 'paid7d' });
    expect(data!.count).toBe(2);
    expect(data!.firms.map((f: { slug: string }) => f.slug)).toEqual(['tradeify', 'phidias']);
    expect(data!.caveat).toMatch(/on-chain payouts only/);
    expect(text).toContain('Sources:');
    expectSources(data, [`${SITE}/`, `${SITE}/methodology`]);
    expect(api.requests[0]).toMatchObject({ path: '/api/firms', apiKey: 'test-key' });
    const all = await call(client, 'list_firms', { category: 'forex' });
    expect(all.data!.firms[0].verifiable).toBe(false);
  });

  it('list_firms summary line ranks by 30d paid whatever the sort order', async () => {
    const { data, text } = await call(client, 'list_firms', { sortBy: 'name' });
    expect(data!.firms.map((f: { slug: string }) => f.slug)).toEqual(['offchainfx', 'phidias', 'tradeify']);
    expect(text).toContain('Top by 30d paid: Tradeify $480,200.25, Phidias $150,000.');
    expect(text.split('\n')[0]).not.toContain('OffChain FX');
  });

  it('firm_stats returns detail and normalises slug case', async () => {
    const { data, text } = await call(client, 'firm_stats', { firm: 'Tradeify' });
    expect(data!.firm.sources[0].chain).toBe('arbitrum');
    expect(text).toMatch(/Tradeify: \$480,200\.25 paid on-chain in 30d/);
    expectSources(data, [`${SITE}/firms/tradeify`]);
    const off = await call(client, 'firm_stats', { firm: 'offchainfx' });
    expect(off.text).toMatch(/not verifiable on-chain/);
  });

  it('firm_payouts recent/largest with limit and before', async () => {
    const recent = await call(client, 'firm_payouts', { firm: 'tradeify', limit: 2 });
    expect(recent.data!.payouts.map((p: { amount: number }) => p.amount)).toEqual([320.75, 18_000]);
    expect(api.requests.at(-1)!.query).toMatchObject({ order: 'recent', limit: '2' });
    const largest = await call(client, 'firm_payouts', { firm: 'tradeify', order: 'largest' });
    expect(largest.data!.payouts[0].amount).toBe(18_000);
    expectSources(largest.data, [`${SITE}/firms/tradeify`]);
    expect(largest.data!.sources.some((s: { url: string }) => s.url.startsWith('https://arbiscan.io/tx/'))).toBe(true);
    const before = await call(client, 'firm_payouts', { firm: 'tradeify', before: '2026-11-30T00:00:00Z' });
    expect(before.data!.count).toBe(1);
  });

  it('firm_daily totals', async () => {
    const { data } = await call(client, 'firm_daily', { firm: 'phidias', days: 3 });
    expect(data!.totals).toEqual({ paid: 45_000.5, payouts: 89 });
    expect(api.requests.at(-1)!.query.days).toBe('3');
    expectSources(data, [`${SITE}/firms/phidias`]);
  });

  it('search_wallet aggregates payouts, lowercases EVM address', async () => {
    const { data, text } = await call(client, 'search_wallet', { wallet: fx.WALLET_A.toUpperCase().replace('0X', '0x') });
    expect(data!.wallet).toBe(fx.WALLET_A);
    expect(data!.totals).toMatchObject({ paid: 11_070.75, payouts: 3, firstAt: '2026-11-28T09:00:00.000Z', lastAt: '2026-12-01T11:58:00.000Z' });
    expect(data!.totals.firms.sort()).toEqual(['phidias', 'tradeify']);
    expect(text).toMatch(/received 3 payouts/);
    expectSources(data, [`${SITE}/firms/tradeify`, `${SITE}/wallet/${fx.WALLET_A}`]);
    const none = await call(client, 'search_wallet', { wallet: '0x9999999999999999999999999999999999999999' });
    expect(none.data!.count).toBe(0);
    expect(none.text).toMatch(/Off-chain payouts are not visible/);
  });

  it('rules with accountSize filter', async () => {
    const { data } = await call(client, 'rules', { firm: 'tradeify', accountSize: 50_000 });
    expect(data!.firm.plans).toHaveLength(1);
    expect(data!.firm.changes).toHaveLength(1);
    expectSources(data, [`${SITE}/rules/tradeify`, 'https://tradeify.co/rules']);
  });

  it('compare_firms side by side, tolerates a firm without rules', async () => {
    const { data } = await call(client, 'compare_firms', { firms: ['tradeify', 'phidias', 'offchainfx'] });
    expect(data!.firms.map((f: { slug: string }) => f.slug)).toEqual(['tradeify', 'phidias', 'offchainfx']);
    expect(data!.firms[0].stats.paid30d).toBe(480_200.25);
    expect(data!.firms[1].rules.plans[0].maxLossType).toBe('static');
    expect(data!.firms[2]).toMatchObject({ rules: null, missing: ['rules: not_found'] });
    expectSources(data, [`${SITE}/compare?a=tradeify&b=phidias`]);
    const bad = await call(client, 'compare_firms', { firms: ['nope', 'nada'] });
    expect(bad.result.isError).toBe(true);
    expect(errorOf(bad.text).code).toBe('not_found');
  });

  it('rule_changes firm + since', async () => {
    const all = await call(client, 'rule_changes', {});
    expect(all.data!.count).toBe(2);
    const some = await call(client, 'rule_changes', { firm: 'tradeify', since: '2026-11-01' });
    expect(some.data!.changes[0].summary).toMatch(/price cut/);
    expect(api.requests.filter((r) => r.path === '/api/rule-changes').at(-1)!.query).toMatchObject({ firm: 'tradeify', since: '2026-11-01' });
    expectSources(some.data, [`${SITE}/rule-changes?firm=tradeify`]);
  });

  it('latest_payouts with filters', async () => {
    const { data } = await call(client, 'latest_payouts', { limit: 3 });
    expect(data!.payouts.map((p: { amount: number }) => p.amount)).toEqual([320.75, 9_500, 18_000]);
    const big = await call(client, 'latest_payouts', { minAmount: 5_000, firm: 'phidias' });
    expect(big.data!.payouts).toHaveLength(1);
    expect(api.requests.at(-1)!.query.limit).toBe('100');
    expectSources(big.data, [`${SITE}/firms/phidias`]);
  });

  it('how_to_subscribe builds a subscribe message', async () => {
    const { data } = await call(client, 'how_to_subscribe', { channel: 'websocket', firms: ['Tradeify'], minAmount: 1000 });
    expect(data!.websocket.url).toBe('wss://fundedlytics.com/ws');
    expect(data!.websocket.subscribeMessage).toEqual({ type: 'subscribe', channels: ['payouts', 'big_payouts', 'rule_changes', 'firm_status'], firms: ['tradeify'], minAmount: 1000 });
    expect(data!.alerts).toBeUndefined();
    expectSources(data, [`${SITE}/developers/websockets`]);
    const all = await call(client, 'how_to_subscribe', {});
    expect(Object.keys(all.data!)).toEqual(expect.arrayContaining(['websocket', 'alerts', 'webhook', 'ruleChangesRss']));
  });
});

describe('calculator tools', () => {
  it('check_rules posts the trades and returns each rule with status, closeness and source', async () => {
    const { data, text } = await call(client, 'check_rules', {
      firm: 'Tradeify', plan: '50K Growth',
      trades: [
        { time: '2026-11-24T15:00:00Z', symbol: 'NQ', size: 1, pnl: 1200 },
        { time: '2026-11-25T15:00:00Z', symbol: 'NQ', size: 1, pnl: -1500 },
        { time: '2026-11-26T15:00:00Z', symbol: 'NQ', size: 1, pnl: 400 },
      ],
    });
    const req = reqTo('/api/tools/check-rules');
    expect(req).toMatchObject({ path: '/api/tools/check-rules', method: 'POST', apiKey: 'test-key' });
    expect((req.body as { firm: string }).firm).toBe('tradeify');
    expect(data!.plan.name).toBe('50K Growth');
    const dd = data!.checks.find((c: { rule: string }) => c.rule === 'max_drawdown');
    expect(dd).toMatchObject({ status: 'pass', hardFail: true, source: 'https://tradeify.co/rules' });
    expect(dd.closeness.limit).toBe(2000);
    const cons = data!.checks.find((c: { rule: string }) => c.rule === 'consistency');
    expect(cons.status).toBe('breach'); // 1,200 of 100 total profit
    expect(data!.checks.find((c: { rule: string }) => c.rule === 'max_position_size').status).toBe('not_recorded');
    expect(text).toMatch(/BREACH of consistency rule/);
    expectSources(data, [`${SITE}/rules/tradeify`, 'https://tradeify.co/rules']);
  });

  it('check_rules needs a unique plan and either trades or days', async () => {
    const many = await call(client, 'check_rules', { firm: 'tradeify', days: [{ date: '2026-11-24', pnl: 10 }] });
    expect(many.result.isError).toBe(true);
    expect(errorOf(many.text)).toMatchObject({ code: 'bad_request', status: 400 });
    expect(errorOf(many.text).message).toMatch(/50K Growth; 100K Growth/);
    const none = await call(client, 'check_rules', { firm: 'tradeify', plan: '50K Growth' });
    expect(errorOf(none.text).message).toMatch(/either trades/);
    const nf = await call(client, 'check_rules', { firm: 'offchainfx', days: [{ date: '2026-11-24', pnl: 10 }] });
    expect(errorOf(nf.text)).toMatchObject({ code: 'not_found' });
  });

  it('payout_calendar returns dated payouts with the rule they depend on', async () => {
    const { data, text } = await call(client, 'payout_calendar', { firm: 'phidias', startDate: '2026-12-01', count: 2 });
    expect(reqTo('/api/tools/payout-calendar')).toMatchObject({ query: { firm: 'phidias', startDate: '2026-12-01', count: '2' } });
    expect(data!.plans[0].dates.map((d: { date: string }) => d.date)).toEqual(['2026-12-08', '2026-12-15']);
    expect(data!.plans[0].dates[0].basis).toMatch(/7 calendar days/);
    expect(text).toMatch(/Phidias 50K Static: next payout on 2026-12-08, then 2026-12-15\. Rule: first payout after 7 calendar days/);
    expectSources(data, [`${SITE}/rules/phidias`, 'https://phidiaspropfirm.com/rules']);
    const bad = await call(client, 'payout_calendar', { firm: 'phidias' });
    expect(errorOf(bad.text).code).toBe('bad_request');
  });

  it('cost_to_funded labels the default pass rate and does the math', async () => {
    const { data, text } = await call(client, 'cost_to_funded', { firm: 'tradeify', accountSize: 50_000 });
    expect(reqTo('/api/tools/cost-to-funded')).toMatchObject({ query: { firm: 'tradeify', accountSize: '50000' } });
    const p = data!.plans[0];
    expect(p.passRate).toMatchObject({ pct: 10, origin: 'default' });
    expect(p.passRate.label).toMatch(/not measured for this firm/);
    expect(p.scenarios[0]).toMatchObject({ expectedAttempts: 10, costUsd: 990 });
    expect(text).toMatch(/expected \$990 to get funded at a 10% pass rate/);
    expect(text).toMatch(/range \$495 to \$1,980 across pass rates 20% to 5%, \$99 to \$2,178 with luck \(1 to 22 attempts/);
    expect(text).toMatch(/generic assumption, not firm data/);
    const mine = await call(client, 'cost_to_funded', { firm: 'tradeify', plan: '100K Growth', passRatePct: 25, applyDeal: false });
    expect(mine.data!.plans[0].scenarios[0].costUsd).toBe(716);
    expect(api.requests.filter((r) => r.path === '/api/tools/cost-to-funded').at(-1)!.query).toMatchObject({ passRatePct: '25', applyDeal: 'false' });
  });
});

describe('verify status on rules and calculators', () => {
  it('rules: plans without a proof are unverified; a held plan has no figures; a verified plan keeps checked_at', async () => {
    const plain = await call(client, 'rules', { firm: 'tradeify' });
    expect(plain.data!.firm.plans.map((p: any) => p.verified)).toEqual(['unverified', 'unverified']);
    expect(plain.text).toMatch(/Checks: 0 verified, 2 unverified\./);
    api.overrides.set('/accounts/data', accountsWith({ 'tradeify~50K Growth': HELD, 'tradeify~100K Growth': VERIFIED }));
    const { data, text } = await call(client, 'rules', { firm: 'tradeify' });
    const [held, ok] = data!.firm.plans;
    expect(held).toMatchObject({
      plan: '50K Growth', accountSize: 50_000, steps: 1, source: 'https://tradeify.co/rules', verified: 'held', checked_at: HELD.at,
      priceUsd: null, profitTargetPct: [], maxLossPct: null, maxLossType: null, profitSplitPct: null, firstPayoutDays: null, payoutCadence: null,
    });
    expect(held.note).toMatch(/held for re-check/);
    expect(ok).toMatchObject({ plan: '100K Growth', priceUsd: 179, verified: 'verified', checked_at: VERIFIED.at });
    expect(ok).not.toHaveProperty('note');
    expect(text).toMatch(/1 verified, 0 unverified, 1 held/);
    // The logged "price cut from $109 to $99" names the held value: left out here (rule_changes keeps the dated log).
    expect(data!.firm.changes).toEqual([]);
    expect(JSON.stringify(data!.firm)).not.toMatch(/\$99\b|"priceUsd":99\b/);
    expect(reqTo('/accounts/data').apiKey).toBeUndefined();
  });

  it('rule_changes leaves out entries of held plans only', async () => {
    const plain = await call(client, 'rule_changes', {});
    expect(plain.data!.changes.map((c: any) => c.field)).toEqual(['50K Growth.priceUsd', '50K Static.profitSplitPct']);
    api.overrides.set('/accounts/data', accountsWith({ 'tradeify~50K Growth': HELD, 'phidias~50K Growth': VERIFIED }));
    const { data, text } = await call(client, 'rule_changes', {});
    expect(data!.changes.map((c: any) => c.field)).toEqual(['50K Static.profitSplitPct']);
    expect(text).not.toMatch(/\$99/);
  });

  it('compare_firms marks every plan and nulls held ones', async () => {
    api.overrides.set('/accounts/data', accountsWith({ 'phidias~50K Static': HELD }));
    const { data } = await call(client, 'compare_firms', { firms: ['tradeify', 'phidias'] });
    expect(data!.firms[0].rules.plans.every((p: any) => p.verified === 'unverified')).toBe(true);
    expect(data!.firms[1].rules.plans[0]).toMatchObject({ verified: 'held', priceUsd: null, maxLossType: null, profitSplitPct: null });
  });

  it('check_rules gives no verdict on a held plan and marks a checked one', async () => {
    api.overrides.set('/accounts/data', accountsWith({ 'tradeify~50K Growth': HELD, 'tradeify~100K Growth': VERIFIED }));
    const days = [{ date: '2026-11-24', pnl: 100 }];
    const held = await call(client, 'check_rules', { firm: 'tradeify', plan: '50K Growth', days });
    expect(held.result.isError).toBe(true);
    expect(errorOf(held.text)).toMatchObject({ code: 'unavailable' });
    expect(errorOf(held.text).message).toMatch(/50K Growth: rule values are held for re-check.*https:\/\/tradeify\.co\/rules/);
    const ok = await call(client, 'check_rules', { firm: 'tradeify', plan: '100K Growth', days });
    expect(ok.data).toMatchObject({ verified: 'verified', checked_at: VERIFIED.at });
    expect(ok.text).toMatch(/Rule values verified\./);
  });

  it('payout_calendar gives no dates for a held plan', async () => {
    api.overrides.set('/accounts/data', accountsWith({ 'phidias~50K Static': HELD }));
    const { data, text } = await call(client, 'payout_calendar', { firm: 'phidias', startDate: '2026-12-01' });
    expect(data!.plans[0]).toMatchObject({ verified: 'held', dates: [], repeats: null, cadence: { kind: 'not-recorded', every: null, firstPayoutDays: null }, plan: { priceUsd: null } });
    expect(text).toMatch(/payout rules held for re-check, no dates given/);
    expect(text).not.toMatch(/2026-12-08/);
  });

  it('cost_to_funded withholds every USD figure of a held plan', async () => {
    api.overrides.set('/accounts/data', accountsWith({ 'tradeify~50K Growth': HELD }));
    const { data, text } = await call(client, 'cost_to_funded', { firm: 'tradeify', accountSize: 50_000 });
    const p = data!.plans[0];
    expect(p).toMatchObject({
      verified: 'held', plan: { priceUsd: null }, evaluationFee: { listUsd: null, usd: null }, retry: { usd: null }, deal: null,
      range: { lowUsd: null, highUsd: null }, costFor90PctUsd: null, luck: { p10CostUsd: null, p90CostUsd: null },
    });
    expect(p.scenarios.every((s: any) => s.costUsd === null && s.costWithDealUsd === null)).toBe(true);
    expect(text).toMatch(/price held for re-check, no cost estimate/);
    expect(text).not.toMatch(/\$990|\$99\b/);
  });

  it('cost_to_funded drops a held deal and its with-deal figures; an unverified deal stays', async () => {
    const deal = {
      id: 'tradeify-growth-30', firm: 'tradeify', name: 'Tradeify', title: '30% off Growth accounts', kind: 'code', pctMax: 30, code: 'GROW30', appliesTo: 'Growth evaluations',
      start: null, end: '2026-12-31', source: 'https://tradeify.co/deal', sourceKind: 'site', origin: 'curated', firstSeen: '2026-11-25', lastSeen: '2026-12-02', status: 'active',
      endedOn: null, endingSoon: false, isNew: false, assetClass: 'futures', checkedAt: '2026-12-02T06:00:00Z', emailSeenAt: null,
    };
    calcDeals.push(deal);
    api.overrides.set('/api/deals', (_q, res) => json(res, [deal]));
    const kept = await call(client, 'cost_to_funded', { firm: 'tradeify', accountSize: 50_000 });
    expect(kept.data!.plans[0].deal).toMatchObject({ id: 'tradeify-growth-30', pctMax: 30 });
    expect(kept.data!.plans[0].scenarios[0].costWithDealUsd).not.toBeNull();
    api.overrides.set('/api/deals', (_q, res) => json(res, [{ ...deal, verify: HELD }]));
    const { data, text } = await call(client, 'cost_to_funded', { firm: 'tradeify', accountSize: 50_000 });
    const p = data!.plans[0];
    expect(p.deal).toBeNull();
    expect(p.dealsSkipped).toContain('tradeify-growth-30: held for re-check');
    expect(p.scenarios.every((s: any) => s.costWithDealUsd === null)).toBe(true);
    expect(p.range).toMatchObject({ withDealLowUsd: null, withDealHighUsd: null });
    expect(p.scenarios[0].costUsd).toBe(990);
    expect(text).not.toMatch(/30% off|GROW30/);
  });
});

describe('error mapping', () => {
  it('unknown firm -> not_found with hint', async () => {
    const { result, text } = await call(client, 'firm_stats', { firm: 'nosuchfirm' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(errorOf(text)).toMatchObject({ code: 'not_found', status: 404 });
    expect(errorOf(text).message).toMatch(/list_firms/);
  });

  it('429 -> rate_limited with retryAfter', async () => {
    api.overrides.set('*', (_q, res) => { res.writeHead(429, { 'retry-after': '17', 'content-type': 'application/json' }); res.end('{"error":"rate_limited"}'); });
    const { text } = await call(client, 'list_firms');
    expect(errorOf(text)).toMatchObject({ code: 'rate_limited', status: 429, retryAfterSeconds: 17 });
  });

  it('5xx -> upstream_error', async () => {
    api.overrides.set('*', (_q, res) => { res.writeHead(503); res.end('{"error":"indexer restarting"}'); });
    const { text } = await call(client, 'list_firms');
    expect(errorOf(text)).toMatchObject({ code: 'upstream_error', status: 503 });
    expect(errorOf(text).message).toMatch(/indexer restarting/);
  });

  it('401 -> unauthorized, 400 -> bad_request', async () => {
    api.overrides.set('*', (_q, res) => { res.writeHead(401); res.end('{"message":"invalid API key"}'); });
    expect(errorOf((await call(client, 'list_firms')).text)).toMatchObject({ code: 'unauthorized', message: 'invalid API key' });
    api.overrides.set('*', (_q, res) => { res.writeHead(400); res.end('{"message":"bad since"}'); });
    expect(errorOf((await call(client, 'rule_changes', { since: '2026-01-01' })).text)).toMatchObject({ code: 'bad_request', message: 'bad since' });
  });

  it('non-JSON and wrong-shape responses -> bad_response', async () => {
    api.overrides.set('*', (_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>oops</html>'); });
    expect(errorOf((await call(client, 'list_firms')).text).code).toBe('bad_response');
    api.overrides.set('*', (_q, res) => { res.writeHead(200); res.end(JSON.stringify([{ slug: 'x' }])); });
    expect(errorOf((await call(client, 'list_firms')).text).code).toBe('bad_response');
  });

  it('unreachable / timeout -> unavailable', async () => {
    const { client: c2, close: close2 } = await inMemoryClient({ apiUrl: 'http://127.0.0.1:9', siteUrl: SITE });
    expect(errorOf((await call(c2, 'list_firms')).text).code).toBe('unavailable');
    await close2();
    api.overrides.set('*', () => { /* never respond */ });
    const { client: c3, close: close3 } = await inMemoryClient({ apiUrl: api.url, timeoutMs: 200 });
    const e = errorOf((await call(c3, 'list_firms')).text);
    expect(e.code).toBe('unavailable');
    expect(e.message).toMatch(/timed out/);
    await close3();
  });
});

describe('public source links', () => {
  it('cite the public site API even when the server reaches the API on an internal address', async () => {
    const { data } = await call(client, 'firm_stats', { firm: 'tradeify' });
    const urls: string[] = data!.sources.map((s: { url: string }) => s.url);
    expect(urls).toContain(`${SITE}/api/firms/tradeify`);
    expect(urls.some((u) => u.startsWith(api.url))).toBe(false);
  });
});
