import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMcpHttpServer } from '../src/http.ts';
import { RateLimiter } from '../src/ratelimit.ts';
import { TOOL_NAMES } from '../src/tools.ts';
import { VERSION } from '../src/version.ts';
import { startFakeApi, type FakeApi } from './fake-api.ts';
import { call } from './helpers.ts';

let api: FakeApi;
beforeAll(async () => { api = await startFakeApi(); });
afterAll(async () => { await api.close(); });
beforeEach(() => { api.requests.length = 0; api.overrides.clear(); });

async function listen(srv: Server): Promise<string> {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
}
const stop = (srv: Server) => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); });

async function httpClient(base: string, headers: Record<string, string> = {}) {
  const client = new Client({ name: 'http-test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }));
  return client;
}

describe('streamable HTTP (hosted)', () => {
  let srv: Server;
  let base: string;
  beforeAll(async () => {
    srv = createMcpHttpServer({ server: { apiUrl: api.url, siteUrl: 'https://fundedlytics.com' }, anonPerMinute: 1000, keyPerMinute: 1000, requireKey: false, log: () => {} });
    base = await listen(srv);
  });
  afterAll(async () => { await stop(srv); });

  it('lists tools and calls one over HTTP, passing X-API-Key through', async () => {
    const client = await httpClient(base, { 'X-API-Key': 'dev-key-123' });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(TOOL_NAMES.length);
    const { data } = await call(client, 'firm_stats', { firm: 'phidias' });
    expect(data!.firm.name).toBe('Phidias');
    expect(api.requests.find((r) => r.path === '/api/firms/phidias')!.apiKey).toBe('dev-key-123');
    await client.close();
  });

  it('caches identical upstream GETs across requests', async () => {
    const client = await httpClient(base);
    await call(client, 'rules', { firm: 'phidias' });
    await call(client, 'rules', { firm: 'phidias' });
    expect(api.requests.filter((r) => r.path === '/api/rules/phidias')).toHaveLength(1);
    await client.close();
  });

  it('healthz, CORS preflight, 405 on GET /mcp, 404 elsewhere, 400 bad JSON, 413 huge body', async () => {
    const h = await fetch(`${base}/healthz`);
    expect(await h.json()).toEqual({ ok: true, name: 'fundedlytics-mcp', version: VERSION });
    const pre = await fetch(`${base}/mcp`, { method: 'OPTIONS' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toMatch(/x-api-key/);
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
    const bad = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{nope' });
    expect(bad.status).toBe(400);
    const huge = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(1_100_000) }) });
    expect(huge.status).toBe(413);
  });
});

describe('hosted MCP needs a key: free-account keys get the basic tools, Pro gets all', () => {
  it('401 without a key or with an unknown one, 403 for Pro-only tools on a free key, 503 when the check is down; Pro keys work (X-API-Key or Bearer)', async () => {
    const checked: string[] = [];
    const srv = createMcpHttpServer({
      server: { apiUrl: api.url, siteUrl: 'https://fundedlytics.com' }, anonPerMinute: 1000, keyPerMinute: 1000, log: () => {},
      checkKey: (k) => { checked.push(k); return Promise.resolve(k === 'pro-key' ? 'ok' : k === 'free-key' ? 'free' : k === 'lapsed-key' ? 'not_pro' : k === 'down' ? 'unavailable' : 'invalid'); },
    });
    const base = await listen(srv);
    const list = (headers: Record<string, string>) => fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    try {
      const none = await list({});
      expect(none.status).toBe(200); // keyless discovery
      const bad = await list({ 'x-api-key': 'nope' });
      expect(bad.status).toBe(401);
      expect(bad.headers.get('www-authenticate')).toMatch(/X-API-Key/);
      expect(((await bad.json()) as { error: { message: string } }).error.message).toMatch(/Invalid API key.*needs an API key.*free Fundedlytics account/);
      const lapsed = await list({ 'x-api-key': 'lapsed-key' });
      expect(lapsed.status).toBe(403);
      expect(((await lapsed.json()) as { error: { message: string } }).error.message).toMatch(/without Fundedlytics Pro/);
      // free-account key: tools/list and basic tools work, Pro-only tools 403 with an upgrade message
      expect((await list({ 'x-api-key': 'free-key' })).status).toBe(200);
      const callTool = (name: string, args: Record<string, unknown>) => fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-api-key': 'free-key' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }),
      });
      const wallet = await callTool('search_wallet', { wallet: '0x1111111111111111111111111111111111111111' });
      expect(wallet.status).toBe(403);
      expect(((await wallet.json()) as { error: { message: string } }).error.message).toMatch(/search_wallet is part of Fundedlytics Pro.*pricing/);
      expect((await list({ 'x-api-key': 'down' })).status).toBe(503);
      expect((await list({ 'x-api-key': 'pro-key' })).status).toBe(200);
      expect((await list({ authorization: 'Bearer pro-key' })).status).toBe(200);
      // ?key= is no longer read (6 Dec 2026): a tool call with it is keyless (401) and the body says to use the header
      const viaUrl = await fetch(`${base}/mcp?key=pro-key`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_firms', arguments: {} } }) });
      expect(viaUrl.status).toBe(401);
      expect(((await viaUrl.json()) as { error: { message: string } }).error.message).toMatch(/\?key= URL parameter is no longer accepted.*X-API-Key/);
      const client = await httpClient(base, { 'X-API-Key': 'pro-key' });
      await call(client, 'firm_stats', { firm: 'phidias' });
      expect(api.requests.find((r) => r.path === '/api/firms/phidias')!.apiKey).toBe('pro-key');
      await client.close();
      expect((await callTool('firm_stats', { firm: 'phidias' })).status).toBe(200);
    } finally {
      await stop(srv);
    }
  });

  it('keyless: initialize, notifications and tools/list work (directory-safe); tools/call and resources/read get 401 with the Bearer challenge', async () => {
    const checked: string[] = [];
    const srv = createMcpHttpServer({
      server: { apiUrl: api.url, siteUrl: 'https://fundedlytics.com', apiKey: 'server-own-key' }, anonPerMinute: 1000, keyPerMinute: 1000, log: () => {},
      checkKey: (k) => { checked.push(k); return Promise.resolve(k === 'pro-key' ? 'ok' : 'invalid'); },
    });
    const base = await listen(srv);
    const post = (body: unknown) => fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(body),
    });
    try {
      // the SDK client does the full handshake and lists tools without a key
      const client = await httpClient(base);
      const pitch = /affiliate|commission(?!s)|\/go\/|pricing|upgrade|fundedlytics\.com\/developers|\?key=/i;
      expect(client.getServerVersion()).toMatchObject({ name: 'fundedlytics' });
      expect(client.getServerVersion()!.description).not.toMatch(pitch);
      expect(client.getInstructions()).not.toMatch(pitch);
      const { tools } = await client.listTools();
      // directory listing: how_to_subscribe is hidden, no affiliate fields in output schemas, neutral descriptions
      expect(tools.map((t) => t.name).sort()).toEqual(TOOL_NAMES.filter((n) => n !== 'how_to_subscribe').sort());
      for (const t of tools) {
        expect(t.description, t.name).not.toMatch(pitch);
        expect(JSON.stringify(t.outputSchema ?? {}), t.name).not.toMatch(/"(affiliate|affiliates|offer|offers|ours)":/);
      }
      expect(tools.find((t) => t.name === 'rank_firms')!.description).toMatch(/^Ranks firms by the Fundedlytics score or a chosen basis/);
      expect((await client.listResources()).resources.length).toBeGreaterThan(0);
      // keyless tools/call: HTTP 401, no upstream request
      await expect(client.callTool({ name: 'firm_stats', arguments: { firm: 'phidias' } })).rejects.toThrow(/sign-in or an API key/);
      expect(api.requests).toHaveLength(0);
      await expect(client.readResource({ uri: 'fundedlytics://firms' })).rejects.toThrow(/sign-in or an API key/);
      expect(api.requests).toHaveLength(0);
      await client.close();

      const raw = await post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_firms', arguments: {} } });
      expect(raw.status).toBe(401);
      expect(raw.headers.get('www-authenticate')).toMatch(/^Bearer resource_metadata="https:\/\/fundedlytics\.com\/\.well-known\/oauth-protected-resource\/mcp", scope="read", ApiKey header="X-API-Key"$/);
      const rawBody = (await raw.json()) as { id: number; error: { message: string; data: { signup: string } } };
      expect(rawBody).toMatchObject({ jsonrpc: '2.0', id: 7, error: { code: -32001, data: { signup: 'https://fundedlytics.com/developers' } } });
      expect(rawBody.error.message).toMatch(/sign-in or an API key.*https:\/\/fundedlytics\.com\/developers.*X-API-Key/);
      const batch = await post([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'rules', arguments: { firm: 'x' } } }, { jsonrpc: '2.0', method: 'notifications/initialized' }]);
      expect(batch.status).toBe(401);
      const replies = (await batch.json()) as Array<{ id: number }>;
      expect(replies.map((m) => m.id)).toEqual([1]);
      expect(checked).toEqual([]); // no key, no key check
    } finally {
      await stop(srv);
    }
  });

  it('keyless requests share the anonymous per-IP rate limit', async () => {
    const srv = createMcpHttpServer({ server: { apiUrl: api.url }, anonPerMinute: 2, keyPerMinute: 100, log: () => {}, checkKey: () => Promise.resolve('ok') });
    const base = await listen(srv);
    const list = () => fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'cf-connecting-ip': '198.51.100.9' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    try {
      expect([(await list()).status, (await list()).status, (await list()).status]).toEqual([200, 200, 429]);
    } finally {
      await stop(srv);
    }
  });

  it('apiKeyChecker maps GET /api/key to a verdict and caches it a minute', async () => {
    const { apiKeyChecker } = await import('../src/http.ts');
    let t = 0;
    const seen: string[] = [];
    const f = ((u: string, init: RequestInit) => {
      const k = (init.headers as Record<string, string>)['x-api-key']!;
      seen.push(`${u} ${k}`);
      return Promise.resolve(new Response(k === 'free' ? '{"valid":true,"plan":"free"}' : '{"valid":true,"plan":"pro"}', { status: k === 'p' || k === 'free' ? 200 : k === 'f' ? 403 : k === 'x' ? 401 : 503 }));
    }) as unknown as typeof fetch;
    const check = apiKeyChecker('http://api:3161/', f, () => t);
    expect(await check('p')).toBe('ok');
    expect(await check('p')).toBe('ok');
    expect(seen).toEqual(['http://api:3161/api/key p']);
    expect(await check('f')).toBe('not_pro');
    expect(await check('free')).toBe('free');
    expect(await check('x')).toBe('invalid');
    expect(await check('d')).toBe('unavailable');
    t += 61_000;
    await check('p');
    expect(seen.filter((s) => s.endsWith(' p'))).toHaveLength(2);
  });
});

describe('rate limiting', () => {
  it('limits anonymous clients per IP and gives keyed clients a higher limit', async () => {
    let t = 0;
    const srv = createMcpHttpServer({
      server: { apiUrl: api.url }, anonPerMinute: 3, keyPerMinute: 6, trustProxy: true, requireKey: false,
      limiter: new RateLimiter(60_000, () => t), log: () => {},
    });
    const base = await listen(srv);
    const ping = (headers: Record<string, string>) => fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const ipA = { 'cf-connecting-ip': '203.0.113.1' };
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await ping(ipA)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    const limited = await ping(ipA);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(((await limited.json()) as { error: { message: string } }).error.message).toMatch(/Rate limit exceeded/);
    expect((await ping({ 'cf-connecting-ip': '203.0.113.2' })).status).toBe(200); // other IP unaffected
    const keyed = [];
    for (let i = 0; i < 7; i++) keyed.push((await ping({ ...ipA, 'x-api-key': 'k1' })).status);
    expect(keyed).toEqual([200, 200, 200, 200, 200, 200, 429]);
    t += 60_000; // window resets
    expect((await ping(ipA)).status).toBe(200);
    await stop(srv);
  });
});

describe('stdio (npm bin)', () => {
  it('spawns src/stdio.ts and calls tools', async () => {
    const entry = fileURLToPath(new URL('../src/stdio.ts', import.meta.url));
    const transport = new StdioClientTransport({
      command: process.execPath, args: [entry], stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', FUNDEDLYTICS_API_URL: api.url, FUNDEDLYTICS_API_KEY: 'stdio-key' },
    });
    const client = new Client({ name: 'stdio-test', version: '0.0.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('search_wallet');
    const { data } = await call(client, 'latest_payouts', { limit: 2 });
    expect(data!.count).toBe(2);
    expect(api.requests.at(-1)!.apiKey).toBe('stdio-key');
    await client.close();
  });

  it('VERSION matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});
