// In-process fake of the Fundedlytics public API (+ /ws feed) serving fixtures.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import * as fx from './fixtures.ts';
import { readFileSync } from 'node:fs';

// The calculator endpoints (/api/tools/*) run on the Fundedlytics API, which is not part of this repo.
// Their responses for the test inputs were recorded from the real calculators over these fixtures.
interface Recorded { status: number; body: unknown }
const recordings: Record<string, Recorded> = JSON.parse(readFileSync(new URL('./calc-recordings.json', import.meta.url), 'utf8'));
const recordKey = (path: string, input: unknown, deals: unknown[]) => JSON.stringify([path, input, deals]);

/** Deals the calculators saw when the responses were recorded (cost_to_funded); part of the recording key. Tests push and clear it. */
export const calcDeals: unknown[] = [];

export type Override = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export interface FakeApi {
  url: string;
  wsUrl: string;
  requests: Array<{ path: string; query: Record<string, string>; apiKey: string | undefined; method?: string; body?: unknown }>;
  wsClientMessages: unknown[];
  wsConnections: number;
  overrides: Map<string, Override>;
  /** Close each websocket after sending this many events (to exercise resume). 0 = never. */
  wsDropAfter: number;
  close(): Promise<void>;
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const notFound = (res: ServerResponse, what = 'not found') => json(res, 404, { error: 'not_found', message: what });

export async function startFakeApi(): Promise<FakeApi> {
  const state: Omit<FakeApi, 'url' | 'wsUrl' | 'close'> = { requests: [], wsClientMessages: [], wsConnections: 0, overrides: new Map(), wsDropAfter: 0 };

  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const p = u.pathname;
    const q = Object.fromEntries(u.searchParams);
    const key = req.headers['x-api-key'];
    const entry: FakeApi['requests'][number] = { path: p, query: q, apiKey: Array.isArray(key) ? key[0] : key, method: req.method };
    state.requests.push(entry);

    const ov = state.overrides.get(p) ?? state.overrides.get('*');
    if (ov) return ov(req, res);

    if (p.startsWith('/api/tools/')) {
      let input: unknown = q;
      if (req.method === 'POST') {
        let raw = '';
        for await (const c of req) raw += String(c);
        entry.body = input = JSON.parse(raw);
      }
      const key = recordKey(p, input, calcDeals);
      const hit = recordings[key];
      return hit ? json(res, hit.status, hit.body) : notFound(res, `no recorded calculator response for ${key}`);
    }

    const limit = q.limit ? Number(q.limit) : undefined;
    const newest = [...fx.payouts].reverse();
    let m: RegExpMatchArray | null;

    if (p === '/api/healthz') return json(res, 200, { ok: true, lastIndexedAt: fx.summary.updatedAt, lagSeconds: 30 });
    if (p === '/api/summary') return json(res, 200, fx.summary);
    if (p === '/api/firms') return json(res, 200, fx.firms);
    if ((m = p.match(/^\/api\/firms\/([^/]+)$/))) {
      const d = fx.firmDetails[decodeURIComponent(m[1]!)];
      return d ? json(res, 200, d) : notFound(res, 'unknown firm');
    }
    if ((m = p.match(/^\/api\/firms\/([^/]+)\/payouts$/))) {
      const slug = decodeURIComponent(m[1]!);
      if (!fx.firmDetails[slug]) return notFound(res, 'unknown firm');
      let list = newest.filter((x) => x.firm === slug);
      if (q.before) list = list.filter((x) => x.at < q.before!);
      if (q.order === 'largest') list = [...list].sort((a, b) => b.amount - a.amount);
      return json(res, 200, list.slice(0, limit ?? 50).map(({ id: _id, ...rest }) => rest));
    }
    if ((m = p.match(/^\/api\/firms\/([^/]+)\/daily$/))) {
      if (!fx.firmDetails[decodeURIComponent(m[1]!)]) return notFound(res, 'unknown firm');
      return json(res, 200, fx.daily.slice(-(Number(q.days ?? 90))));
    }
    if (p === '/api/payouts/latest') return json(res, 200, newest.slice(0, limit ?? 20).map(({ id: _id, ...rest }) => rest));
    if (p === '/api/payouts/since') {
      const cursor = Number(q.cursor ?? 0);
      const items = fx.payouts.filter((x) => x.id > cursor).slice(0, limit ?? 500);
      return json(res, 200, { items, nextCursor: items.at(-1)?.id ?? cursor });
    }
    if ((m = p.match(/^\/api\/wallets\/([^/]+)\/payouts$/))) {
      const w = decodeURIComponent(m[1]!).toLowerCase();
      return json(res, 200, newest.filter((x) => x.to === w).slice(0, limit ?? 100).map(({ id: _id, ...rest }) => rest));
    }
    if (p === '/api/rules') return json(res, 200, Object.values(fx.rules));
    if ((m = p.match(/^\/api\/rules\/([^/]+)$/))) {
      const r = fx.rules[decodeURIComponent(m[1]!)];
      return r ? json(res, 200, r) : notFound(res, 'no rules for firm');
    }
    if (p === '/api/rule-changes') {
      let list = fx.ruleChanges;
      if (q.firm) list = list.filter((c) => c.firm === q.firm);
      if (q.since) list = list.filter((c) => c.date >= q.since!.slice(0, 10));
      return json(res, 200, list.slice(0, limit ?? 50));
    }
    return notFound(res);
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws: WebSocket, req) => {
    state.wsConnections++;
    const authed = Boolean(req.headers['x-api-key'] || new URL(req.url ?? '/', 'http://x').searchParams.get('key'));
    ws.send(JSON.stringify({ type: 'hello', serverTime: new Date().toISOString(), authenticated: authed, limits: { maxSubscriptions: 10 } }));
    let sent = 0;
    ws.on('message', (raw) => {
      let msg: { type?: string; since?: string; firms?: string[]; minAmount?: number };
      try { msg = JSON.parse(String(raw)); } catch { ws.send(JSON.stringify({ type: 'error', code: 'bad_json', message: 'invalid JSON' })); return; }
      state.wsClientMessages.push(msg);
      if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (msg.type !== 'subscribe') return;
      const since = msg.since ? Number(msg.since) : 0;
      for (const ev of fx.feedEvents) {
        if (Number(ev.id) <= since) continue;
        if (msg.firms?.length && !msg.firms.includes(ev.firm ?? '')) continue;
        if (msg.minAmount && 'payout' in ev && ev.payout.amount < msg.minAmount) continue;
        ws.send(JSON.stringify({ type: 'event', event: ev }));
        sent++;
        if (state.wsDropAfter && sent >= state.wsDropAfter) { ws.close(1012, 'restart'); return; }
      }
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const api: FakeApi = Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    close: async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  });
  return api;
}
