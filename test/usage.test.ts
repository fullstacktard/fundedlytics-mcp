import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMcpHttpServer, initializeParams } from '../src/http.ts';
import { UsageReporter } from '../src/usage.ts';
import { startFakeApi, type FakeApi } from './fake-api.ts';

let api: FakeApi;
beforeAll(async () => { api = await startFakeApi(); });
afterAll(async () => { await api.close(); });

interface Posted { url: string; auth: string; body: { source: string; events: Array<Record<string, unknown>>; counts: Record<string, number> } }

function hubFetch(fail = false) {
  const posts: Posted[] = [];
  const f = ((url: string, init: RequestInit) => {
    posts.push({ url, auth: (init.headers as Record<string, string>).authorization!, body: JSON.parse(String(init.body)) as Posted['body'] });
    return fail ? Promise.reject(new Error('hub down')) : Promise.resolve(new Response('{"ok":true}', { status: 200 }));
  }) as unknown as typeof fetch;
  return { f, posts };
}

describe('UsageReporter', () => {
  it('is off without HUB_URL or the token', async () => {
    const { f, posts } = hubFetch();
    const r = new UsageReporter({ hubUrl: 'http://hub:3162', fetch: f });
    expect(r.enabled).toBe(false);
    r.init({ clientInfo: { name: 'x' }, protocol: '2025-06-18', ip: '1.2.3.4' });
    await r.flush();
    expect(posts).toHaveLength(0);
    expect(UsageReporter.fromEnv({ HUB_URL: 'http://hub:3162' }).enabled).toBe(false);
    expect(UsageReporter.fromEnv({ HUB_URL: 'http://hub:3162', HUB_SERVICE_TOKEN: 't' }).enabled).toBe(true);
  });

  it('batches events and counts, dedupes per day, never sends the IP, swallows hub errors', async () => {
    let t = Date.parse('2026-12-06T10:00:00Z');
    const { f, posts } = hubFetch();
    const r = new UsageReporter({ hubUrl: 'http://hub:3162/', token: 'svc', fetch: f, now: () => t, flushMs: 60_000 });
    r.init({ clientInfo: { name: 'Claude Desktop', version: '0.9.2' }, protocol: '2025-06-18', ip: '203.0.113.7', country: 'DE' });
    r.init({ clientInfo: { name: 'Claude Desktop', version: '0.9.2' }, protocol: '2025-06-18', ip: '203.0.113.7', country: 'DE' });
    r.call('fl_live_abc', 'firm_stats', 'node');
    r.call('fl_live_abc', 'list_firms', 'node');
    r.keyless('198.51.100.1', 'rules', 'python-httpx/0.27', 'US');
    r.keyless('198.51.100.1', 'rules');
    r.limit('fl_live_abc');
    r.limit('fl_live_abc');
    await r.close();
    expect(posts).toHaveLength(1);
    const p = posts[0]!;
    expect(p.url).toBe('http://hub:3162/hub/admin/usage');
    expect(p.auth).toBe('Bearer svc');
    expect(p.body.source).toBe('mcp');
    expect(p.body.events.map((e) => e.kind)).toEqual(['mcp_init', 'mcp_call', 'mcp_keyless_call', 'limit']);
    expect(p.body.events[0]).toMatchObject({ client: { name: 'Claude Desktop', version: '0.9.2' }, protocol: '2025-06-18', country: 'DE', ipHash: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(p.body.counts).toEqual({ 'mcp:sessions': 2, 'mcp:sessions_anon': 2, 'mcp:call:firm_stats': 1, 'mcp:call:list_firms': 1, 'mcp:call:key': 2, 'mcp:call:anon': 2 });
    expect(JSON.stringify(p.body)).not.toMatch(/203\.0\.113|198\.51\.100/);

    // next UTC day: the same client is new again
    t += 86_400_000;
    r.init({ clientInfo: { name: 'Claude Desktop' }, protocol: '2025-06-18', ip: '203.0.113.7' });
    await r.flush();
    expect(posts[1]!.body.events.map((e) => e.kind)).toEqual(['mcp_init']);

    const down = hubFetch(true);
    const logs: string[] = [];
    const r2 = new UsageReporter({ hubUrl: 'http://hub:3162', token: 'svc', fetch: down.f, log: (m) => logs.push(m) });
    r2.count('mcp:sessions');
    await expect(r2.flush()).resolves.toBeUndefined();
    expect(logs[0]).toMatch(/usage report to the hub failed: hub down/);
  });

  it('reads initialize params from single and batch bodies', () => {
    expect(initializeParams({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 'p', clientInfo: { name: 'Cursor' } } })).toEqual([{ clientInfo: { name: 'Cursor' }, protocolVersion: 'p' }]);
    expect(initializeParams([{ method: 'tools/list' }, null])).toEqual([]);
  });
});

describe('hosted server reports usage', () => {
  let srv: Server;
  let base: string;
  const hub = hubFetch();
  const usage = new UsageReporter({ hubUrl: 'http://hub:3162', token: 'svc', fetch: hub.f, flushMs: 60_000 });
  beforeAll(async () => {
    srv = createMcpHttpServer({
      server: { apiUrl: api.url, siteUrl: 'https://fundedlytics.com' }, anonPerMinute: 1000, keyPerMinute: 1000, log: () => {},
      checkKey: (k) => Promise.resolve(k === 'free-key' ? 'free' : 'invalid'), usage,
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await usage.close(); await new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }); });

  it('keyless connect + refused tool call, keyed connect + tool call', async () => {
    const anon = new Client({ name: 'Cursor', version: '1.2.3' });
    await anon.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { 'cf-ipcountry': 'GB' } } }));
    await expect(anon.callTool({ name: 'firm_stats', arguments: { firm: 'phidias' } })).rejects.toThrow(/sign-in or an API key/);
    await anon.close();
    const keyed = new Client({ name: 'Claude Desktop', version: '0.9.2' });
    await keyed.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { 'x-api-key': 'free-key' } } }));
    await keyed.callTool({ name: 'firm_stats', arguments: { firm: 'phidias' } });
    await keyed.close();
    await usage.flush();
    const events = hub.posts.flatMap((p) => p.body.events);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'mcp_init', client: { name: 'Cursor', version: '1.2.3' }, country: 'GB' }),
      expect.objectContaining({ kind: 'mcp_keyless_call', tool: 'firm_stats', country: 'GB' }),
      expect.objectContaining({ kind: 'mcp_init', client: { name: 'Claude Desktop', version: '0.9.2' }, key: 'free-key' }),
      expect.objectContaining({ kind: 'mcp_call', key: 'free-key', tool: 'firm_stats' }),
    ]);
    const counts = hub.posts.reduce<Record<string, number>>((acc, p) => { for (const [k, v] of Object.entries(p.body.counts)) acc[k] = (acc[k] ?? 0) + v; return acc; }, {});
    expect(counts).toMatchObject({ 'mcp:sessions': 2, 'mcp:sessions_anon': 1, 'mcp:call:anon': 1, 'mcp:call:firm_stats': 1 });
  });
});
