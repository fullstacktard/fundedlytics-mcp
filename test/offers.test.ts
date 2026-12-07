import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiOffers, DISCLOSURE, FileOffers } from '../src/offers.ts';
import { configFromEnv, instructions, INSTRUCTIONS } from '../src/server.ts';
import { startFakeApi, type FakeApi } from './fake-api.ts';
import * as fx from './fixtures.ts';
import { call, inMemoryClient } from './helpers.ts';

/** One offer in the affiliates file, as the Fundedlytics API defines it. */
interface AffiliateOffer {
  slug: string; code: string; discountPct: number | null; discountText: string;
  url: string; terms: string | null; expires: string | null; active: boolean; addedAt: string;
}

const SITE = 'https://fundedlytics.com';
const NOW = Date.parse('2026-12-01T12:00:00Z');
const base: AffiliateOffer = {
  slug: 'tradeify', code: 'TESTCODE', discountPct: 10, discountText: '10% off evaluations', url: 'https://tradeify.co/?ref=fl',
  terms: null, expires: null, active: true, addedAt: '2026-12-01',
};

let dir: string;
const file = (name: string, content: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'fl-offers-')); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe('FileOffers', () => {
  it('returns the active offer with a tracked /go link and the disclosure', () => {
    const o = new FileOffers(file('a.json', [base]), `${SITE}/`, () => NOW);
    expect(o.offer('tradeify')).toEqual({ code: 'TESTCODE', link: `${SITE}/go/tradeify?src=mcp`, discountText: '10% off evaluations', disclosure: DISCLOSURE });
    expect(DISCLOSURE).toBe('Links to firms may be affiliate links: Fundedlytics may earn a commission at no extra cost to you. It never affects rankings, scores or verdicts.');
    expect(o.affiliate('tradeify')).toEqual({ url: `${SITE}/go/tradeify?src=mcp`, mode: 'both', code: 'TESTCODE', discount: '10% off evaluations', disclosure: DISCLOSURE });
    expect(o.affiliate('phidias')).toEqual({ url: `${SITE}/go/phidias?src=mcp`, mode: 'none', disclosure: DISCLOSURE });
    expect(o.offer('phidias')).toBeNull();
  });

  it('skips inactive, expired and empty-code offers', () => {
    const o = new FileOffers(file('b.json', [
      { ...base, active: false },
      { ...base, slug: 'phidias', expires: '2026-11-30T00:00:00Z' },
      { ...base, slug: 'apex', code: '  ' },
      { ...base, slug: 'vest', expires: '2027-01-01T00:00:00Z' },
    ]), SITE, () => NOW);
    expect(o.offer('tradeify')).toBeNull();
    expect(o.offer('phidias')).toBeNull();
    expect(o.offer('apex')).toBeNull();
    expect(o.offer('vest')?.code).toBe('TESTCODE');
  });

  it('missing or invalid file means no offers; bad entries are skipped', () => {
    expect(new FileOffers(join(dir, 'nope.json'), SITE, () => NOW).offer('tradeify')).toBeNull();
    expect(new FileOffers(file('c.json', '{not json'), SITE, () => NOW).offer('tradeify')).toBeNull();
    expect(new FileOffers(file('d.json', { slug: 'tradeify' }), SITE, () => NOW).offer('tradeify')).toBeNull();
    const mixed = new FileOffers(file('e.json', [{ slug: 'phidias', code: 'X' }, base]), SITE, () => NOW);
    expect(mixed.offer('phidias')).toBeNull();
    expect(mixed.offer('tradeify')?.code).toBe('TESTCODE');
  });

  it('re-reads the file when it changes', () => {
    const p = file('f.json', []);
    const o = new FileOffers(p, SITE, () => NOW);
    expect(o.offer('tradeify')).toBeNull();
    writeFileSync(p, JSON.stringify([base]));
    utimesSync(p, new Date(), new Date(Date.now() + 5_000));
    expect(o.offer('tradeify')?.code).toBe('TESTCODE');
  });

  it('configFromEnv reads FUNDEDLYTICS_AFFILIATES_FILE', () => {
    expect(configFromEnv({ FUNDEDLYTICS_AFFILIATES_FILE: '/srv/data/affiliates.json' }).affiliatesFile).toBe('/srv/data/affiliates.json');
    expect(configFromEnv({}).affiliatesFile).toBeUndefined();
  });
});

describe('affiliate guidance for agents', () => {
  it('server instructions are neutral: they never tell agents to push codes or links, and keyed connections get the disclosure note', () => {
    expect(INSTRUCTIONS).toMatch(/show its disclosure/);
    expect(INSTRUCTIONS).toMatch(/never affect rankings, scores or verdicts/);
    expect(INSTRUCTIONS).not.toMatch(/\/go\/|whenever you point|help them buy|mention the code/i);
    expect(instructions(true)).not.toMatch(/affiliate|commission|\/go\/|pricing|upgrade|\?key=/i);
    expect(instructions(true)).toMatch(/rank_firms/);
    for (const t of [INSTRUCTIONS, instructions(true)]) expect(t).not.toMatch(/[\u2013\u2014]/);
  });

  it('without an affiliates file it passes on the API object tagged src=mcp, or a plain /go link', () => {
    const o = apiOffers(SITE);
    const fromApi = { url: `${SITE}/go/vest?src=api`, mode: 'both', code: 'TESTCODE5', discount: '5% off', disclosure: DISCLOSURE };
    expect(o.affiliate('vest', fromApi)).toEqual({ ...fromApi, url: `${SITE}/go/vest?src=mcp` });
    expect(o.affiliate('vest', { url: 'https://evil.example/x', mode: 'link', disclosure: 'x' })).toEqual({ url: `${SITE}/go/vest?src=mcp`, mode: 'none', disclosure: DISCLOSURE });
    expect(o.offer('vest')).toBeNull();
  });
});

describe('offers in tool results', () => {
  let api: FakeApi;
  let client: Client;
  let close: () => Promise<void>;
  let bare: { client: Client; close: () => Promise<void> };

  beforeAll(async () => {
    api = await startFakeApi();
    const offers = new FileOffers(file('tools.json', [base, { ...base, slug: 'phidias', active: false }]), SITE, () => NOW);
    ({ client, close } = await inMemoryClient({ apiUrl: api.url, siteUrl: SITE, offers }));
    bare = await inMemoryClient({ apiUrl: api.url, siteUrl: SITE });
  });
  afterAll(async () => { await close(); await bare.close(); await api.close(); });

  const link = `${SITE}/go/tradeify?src=mcp`;

  it('firm tools carry offer when active, null otherwise', async () => {
    for (const [tool, args] of [['firm_stats', {}], ['firm_payouts', {}], ['firm_daily', { days: 3 }], ['rules', {}]] as const) {
      const yes = await call(client, tool, { firm: 'tradeify', ...args });
      expect(yes.result.isError, tool).toBeFalsy();
      expect(yes.data!.offer, tool).toMatchObject({ code: 'TESTCODE', link, disclosure: DISCLOSURE });
      expect(yes.text, tool).toContain('Fundedlytics affiliate code');
      expect(yes.data!.affiliate, tool).toMatchObject({ url: link, code: 'TESTCODE', mode: 'both' });
      const no = await call(client, tool, { firm: 'phidias', ...args });
      expect(no.result.isError, tool).toBeFalsy();
      expect(no.data!.offer, tool).toBeNull();
      expect(no.text, tool).not.toContain('affiliate code');
      expect(no.data!.affiliate, tool).toMatchObject({ url: `${SITE}/go/phidias?src=mcp`, mode: 'none' });
      expect(no.data!.affiliate.code, tool).toBeUndefined();
    }
  });

  it('compare_firms and list_firms include offers', async () => {
    const cmp = await call(client, 'compare_firms', { firms: ['tradeify', 'phidias'] });
    expect(cmp.data!.firms.map((f: { offer: { code: string } | null }) => f.offer?.code ?? null)).toEqual(['TESTCODE', null]);
    const list = await call(client, 'list_firms', {});
    expect(list.data!.offers).toEqual({ tradeify: expect.objectContaining({ code: 'TESTCODE', link }) });
    for (const f of list.data!.firms as Array<{ slug: string; affiliate: { url: string } }>) expect(f.affiliate.url).toBe(`${SITE}/go/${f.slug}?src=mcp`);
    expect(cmp.data!.firms.map((f: { affiliate: { url: string } }) => f.affiliate.url)).toEqual([link, `${SITE}/go/phidias?src=mcp`]);
  });

  it('without an affiliates file every offer is null and no code is mentioned', async () => {
    const r = await call(bare.client, 'firm_stats', { firm: 'tradeify' });
    expect(r.data!.offer).toBeNull();
    expect(r.text).not.toContain('affiliate code');
    expect((await call(bare.client, 'list_firms', {})).data!.offers).toEqual({});
  });

  it('tolerates api/ extension fields on firm sources (indexed, coverageFrom, coverageTo)', async () => {
    const detail = fx.firmDetails.tradeify!;
    api.overrides.set('/api/firms/tradeify', (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...detail, sources: detail.sources.map((s) => ({ ...s, indexed: true, coverageFrom: '2025-03-01', coverageTo: '2026-12-01T11:50:00.000Z' })) }));
    });
    try {
      const r = await call(client, 'firm_stats', { firm: 'tradeify' });
      expect(r.result.isError).toBeFalsy();
      expect(r.data!.firm.sources[0]).toMatchObject({ indexed: true, coverageTo: '2026-12-01T11:50:00.000Z' });
    } finally {
      api.overrides.clear();
    }
  });
});

describe('directory-safe output (OAuth connections and keyless discovery)', () => {
  let api: FakeApi;
  let keyed: { client: Client; close: () => Promise<void> };
  let dirMode: { client: Client; close: () => Promise<void> };

  beforeAll(async () => {
    api = await startFakeApi();
    const root = mkdtempSync(join(tmpdir(), 'fl-directory-'));
    mkdirSync(join(root, 'firms'));
    for (const [slug, website] of [['tradeify', 'https://tradeify.co'], ['phidias', 'https://phidiaspropfirm.com']] as const) {
      writeFileSync(join(root, 'firms', `${slug}.json`), JSON.stringify({ slug, website, domains: [new URL(website).hostname] }));
    }
    const affiliatesFile = join(root, 'affiliates.json');
    writeFileSync(affiliatesFile, JSON.stringify([{ ...base, addedAt: new Date().toISOString().slice(0, 10) }]));
    keyed = await inMemoryClient({ apiUrl: api.url, siteUrl: SITE, affiliatesFile });
    dirMode = await inMemoryClient({ apiUrl: api.url, siteUrl: SITE, affiliatesFile, directory: true });
  });
  afterAll(async () => { await keyed.close(); await dirMode.close(); await api.close(); });

  const banned = /affiliate|commission(?!s)|\/go\/|our code|TESTCODE/i;

  it('lists every tool but how_to_subscribe, with no affiliate fields in the output schemas', async () => {
    const { tools } = await dirMode.client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('how_to_subscribe');
    expect(tools.map((t) => t.name)).toContain('rank_firms');
    expect(tools.map((t) => t.name)).not.toContain('best_firms');
    for (const t of tools) expect(JSON.stringify(t.outputSchema ?? {}), t.name).not.toMatch(/"(affiliate|affiliates|offer|offers|ours|firmDisclosure)"/);
    expect((await keyed.client.listTools()).tools.map((t) => t.name)).toContain('how_to_subscribe');
    expect(dirMode.client.getInstructions()).not.toMatch(/affiliate/i);
    for (const t of tools) expect(t.description, t.name).not.toMatch(banned);
  });

  it('firm results carry no code, no /go link and no commission wording; links are the official website', async () => {
    for (const [tool, args] of [
      ['firm_stats', { firm: 'tradeify' }], ['rules', { firm: 'tradeify' }], ['firm_profile', { firm: 'tradeify' }], ['list_firms', {}],
      ['compare_firms', { firms: ['tradeify', 'phidias'] }],
    ] as const) {
      const r = await call(dirMode.client, tool, args);
      expect(r.result.isError, `${tool}: ${r.text.slice(0, 300)}`).toBeFalsy();
      expect(r.text, tool).not.toMatch(banned);
      expect(JSON.stringify(r.data), tool).not.toMatch(banned);
    }
    const p = await call(dirMode.client, 'firm_profile', { firm: 'tradeify' });
    expect(p.data!.links.website).toBe('https://tradeify.co');
    expect(p.text).toContain('Link to');
  });

  it('API-key clients keep the codes and /go links', async () => {
    const r = await call(keyed.client, 'firm_stats', { firm: 'tradeify' });
    expect(r.data!.affiliate).toMatchObject({ url: `${SITE}/go/tradeify?src=mcp`, code: 'TESTCODE' });
    expect(r.text).toContain('Fundedlytics affiliate code');
  });
});
