import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMcpHttpServer } from '../src/http.ts';
import { bearerChallenge, protectedResourceMetadata } from '../src/oauth.ts';
import { startFakeApi, type FakeApi } from './fake-api.ts';

let api: FakeApi;
let srv: Server;
let base: string;
const oauth = { publicUrl: 'https://fundedlytics.com', appsChallenge: 'challenge-token-abc' };

beforeAll(async () => {
  api = await startFakeApi();
  srv = createMcpHttpServer({
    server: { apiUrl: api.url, siteUrl: 'https://fundedlytics.com' },
    anonPerMinute: 1000,
    keyPerMinute: 1000,
    log: () => {},
    oauth,
    checkKey: (k) => Promise.resolve(k === 'fl_oat_good' ? 'free' : k === 'fl_live_key' ? 'free' : 'invalid'),
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(async () => {
  srv.closeAllConnections();
  await new Promise<void>((r) => srv.close(() => r()));
  await api.close();
});

const rpc = (method: string, params: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }),
  });

describe('MCP OAuth resource server (ChatGPT plugin)', () => {
  it('serves RFC 9728 protected resource metadata at the path-inserted, root and appended URLs', async () => {
    for (const p of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource', '/mcp/.well-known/oauth-protected-resource']) {
      const r = await fetch(`${base}${p}`);
      expect(r.status).toBe(200);
      expect(r.headers.get('access-control-allow-origin')).toBe('*');
      expect(await r.json()).toEqual(protectedResourceMetadata(oauth));
    }
    expect(protectedResourceMetadata(oauth)).toMatchObject({
      resource: 'https://fundedlytics.com/mcp',
      authorization_servers: ['https://fundedlytics.com'],
      scopes_supported: ['read'],
    });
  });

  it('serves the domain verification token as plain text', async () => {
    const r = await fetch(`${base}/.well-known/openai-apps-challenge`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await r.text()).toBe('challenge-token-abc');
  });

  it('keyless initialize and tools/list still work', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.status).toBe(200);
    const list = await rpc('tools/list', {});
    expect(list.status).toBe(200);
    expect(((await list.json()) as { result: { tools: unknown[] } }).result.tools.length).toBeGreaterThan(5);
  });

  it('a keyless tools/call gets 401 with the Bearer resource_metadata challenge and a body that links to /developers', async () => {
    const r = await rpc('tools/call', { name: 'list_firms', arguments: {} });
    expect(r.status).toBe(401);
    const h = r.headers.get('www-authenticate')!;
    expect(h).toMatch(/^Bearer resource_metadata="https:\/\/fundedlytics\.com\/\.well-known\/oauth-protected-resource\/mcp", scope="read"/);
    expect(h).not.toContain('error=');
    const body = (await r.json()) as { id: number; error: { message: string; data: { signup: string } } };
    expect(body.id).toBe(7);
    expect(body.error.data.signup).toBe('https://fundedlytics.com/developers');
  });

  it('OAuth connections get directory-safe tools (no how_to_subscribe, no best_firms alias); API keys keep the alias', async () => {
    const list = await rpc('tools/list', {}, { authorization: 'Bearer fl_oat_good' });
    const names = ((await list.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    expect(names).not.toContain('how_to_subscribe');
    expect(names).toContain('rank_firms');
    const viaToken = await rpc('tools/call', { name: 'best_firms', arguments: { kind: 'best' } }, { authorization: 'Bearer fl_oat_good' });
    expect(((await viaToken.json()) as { result?: { isError?: boolean }; error?: unknown }).result?.isError ?? true).toBe(true);
    const viaKey = await rpc('tools/call', { name: 'best_firms', arguments: { kind: 'cheapest' } }, { 'x-api-key': 'fl_live_key' });
    const kb = (await viaKey.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(kb.result.content[0]!.text).not.toMatch(/not found/i);
  });

  it('an expired or revoked access token gets 401 with a Bearer resource_metadata challenge', async () => {
    const r = await rpc('tools/list', {}, { authorization: 'Bearer fl_oat_expired' });
    expect(r.status).toBe(401);
    const h = r.headers.get('www-authenticate')!;
    expect(h).toContain('Bearer resource_metadata="https://fundedlytics.com/.well-known/oauth-protected-resource/mcp"');
    expect(h).toContain('error="invalid_token"');
    expect(r.headers.get('access-control-expose-headers')).toContain('www-authenticate');
    expect(((await r.json()) as { error: { message: string } }).error.message).toMatch(/Sign in again/);
  });

  it('a valid access token calls tools and is passed to the API like a key', async () => {
    const r = await rpc('tools/call', { name: 'firm_stats', arguments: { firm: 'phidias' } }, { authorization: 'Bearer fl_oat_good' });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { result: { isError?: boolean } };
    expect(body.result.isError).toBeFalsy();
    expect(api.requests.some((q) => q.apiKey === 'fl_oat_good')).toBe(true);
  });

  it('a Pro-only tool on a free OAuth connection is a tool error without an upgrade pitch; API keys keep the 403', async () => {
    const r = await rpc('tools/call', { name: 'search_wallet', arguments: { address: '0x0000000000000000000000000000000000000001' } }, { authorization: 'Bearer fl_oat_good' });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/not included in the free Fundedlytics plan/);
    expect(body.result.content[0]!.text).not.toMatch(/[Uu]pgrade/);
    const k = await rpc('tools/call', { name: 'search_wallet', arguments: { address: '0x0000000000000000000000000000000000000001' } }, { 'x-api-key': 'fl_live_key' });
    expect(k.status).toBe(403);
  });

  it('challenge strings stay well formed', () => {
    expect(bearerChallenge(oauth, 'invalid_token', 'say "hi"')).toBe(
      'Bearer resource_metadata="https://fundedlytics.com/.well-known/oauth-protected-resource/mcp", scope="read", error="invalid_token", error_description="say hi"',
    );
  });
});
