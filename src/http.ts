// Hosted entry point: stateless Streamable HTTP MCP server on PORT (default 3163), path /mcp.
import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ResponseCache } from './client.ts';
import { RateLimiter } from './ratelimit.ts';
import { configFromEnv, createServer, type ServerConfig } from './server.ts';
import { VERSION } from './version.ts';
import { FileOffers } from './offers.ts';
import { DEFAULT_SITE_URL } from './links.ts';
import { PRO_ONLY_TOOLS } from './content.ts';
import { UsageReporter } from './usage.ts';
import {
  APPS_CHALLENGE_PATH,
  bearerChallenge,
  OAUTH_ACCESS_PREFIX,
  oauthResourceFromEnv,
  protectedResourceMetadata,
  RESOURCE_METADATA_PATHS,
  type OAuthResourceConfig,
} from './oauth.ts';

export interface HttpOptions {
  server?: ServerConfig;
  /** Requests per minute without an API key (per client IP). */
  anonPerMinute?: number;
  /** Requests per minute with an X-API-Key (per IP and per key). */
  keyPerMinute?: number;
  /** Read client IP from CF-Connecting-IP / X-Real-IP / X-Forwarded-For (behind Caddy + Cloudflare). */
  trustProxy?: boolean;
  maxBodyBytes?: number;
  cacheTtlMs?: number;
  limiter?: RateLimiter;
  log?: (msg: string) => void;
  /**
   * Tool calls need an API key (a free account gets one), checked against the API's GET /api/key (verdicts cached a minute). A free-account key gets the basic
   * tools (PRO_ONLY_TOOLS answer 403); the API enforces the free plan's per-minute and daily limits and history caps.
   * Discovery (OPEN_METHODS: initialize, notifications, ping, tools/prompts/resources list) works without a key,
   * rate limited per IP; a keyless tools/call gets HTTP 401 with the OAuth Bearer challenge
   * (RFC 9728 resource_metadata) and a body that links to the key sign-up page.
   * Default true; MCP_REQUIRE_KEY=0 turns it off.
   */
  requireKey?: boolean;
  /** Override the key check (tests). Returns 'ok' (Pro) | 'free' | 'invalid' | 'not_pro' | 'unavailable'. */
  checkKey?: (key: string) => Promise<KeyVerdict>;
  /** Developer usage for the hub's admin feed (usage.ts); fire and forget. main() builds it from HUB_URL + HUB_SERVICE_TOKEN. */
  usage?: UsageReporter;
  /** OAuth resource metadata and challenges (oauth.ts); main() reads MCP_PUBLIC_URL, MCP_OAUTH_ISSUER, OPENAI_APPS_CHALLENGE. */
  oauth?: OAuthResourceConfig;
}

/** 'ok' = Pro key, 'free' = free-account key, 'not_pro' = refused by an API without free keys (older build). */
export type KeyVerdict = 'ok' | 'free' | 'invalid' | 'not_pro' | 'unavailable';

export { PRO_ONLY_TOOLS } from './content.ts';

export const MCP_KEY_REQUIRED =
  'The Fundedlytics MCP server needs an API key for tool calls: send it as the X-API-Key header (or Authorization: Bearer). ' +
  'Any free Fundedlytics account can create one at https://fundedlytics.com/account#keys (free plan: the basic tools at a low daily limit; Pro: every tool, full history, higher limits).';
export const MCP_PRO_REQUIRED = 'This API key belongs to an account without Fundedlytics Pro. MCP access is part of Pro: https://fundedlytics.com/pricing';
/** Pro-only tool on an OAuth connection (ChatGPT): states the plan limit and links the plans page, no upgrade pitch. */
export const mcpToolNotInPlan = (tool: string) =>
  `${tool} is not included in the free Fundedlytics plan, so it cannot run on this connection. The other tools work. Plans: https://fundedlytics.com/pricing`;
export const mcpToolProRequired = (tool: string) =>
  `${tool} is part of Fundedlytics Pro. Your free API key covers every other tool (recent firm_payouts and 30 days of firm_daily). ` +
  'Upgrade for wallet search, full history and higher limits: https://fundedlytics.com/pricing';

export const KEY_SIGNUP_URL = 'https://fundedlytics.com/developers';
export const MCP_FREE_KEY_NEEDED =
  'Fundedlytics tool calls need a sign-in or an API key. Connect your Fundedlytics account when your app asks, or create an API key at ' +
  `${KEY_SIGNUP_URL} and send it as the X-API-Key header (or Authorization: Bearer <key>).`;
/** Added to the 401 body when a client still sends ?key= (no longer read, 6 Dec 2026). */
export const QUERY_KEY_REMOVED = 'The ?key= URL parameter is no longer accepted: send the key as the X-API-Key header instead.';

/** JSON-RPC methods that work without an API key: the handshake and discovery. */
export const OPEN_METHODS: ReadonlySet<string> = new Set(['initialize', 'ping', 'tools/list', 'prompts/list', 'resources/list', 'resources/templates/list']);
const isOpen = (method: unknown) => typeof method !== 'string' || OPEN_METHODS.has(method) || method.startsWith('notifications/');

/**
 * For a keyless request body: null when every message is open (handshake, notifications, list methods), otherwise
 * the JSON-RPC error replies to send with HTTP 401 (one per gated request with an id). Non-object bodies return null
 * (the transport rejects them).
 */
export function keylessReplies(body: unknown, message: string = MCP_FREE_KEY_NEEDED): unknown[] | null {
  const msgs = Array.isArray(body) ? body : [body];
  if (msgs.every((m) => !m || typeof m !== 'object' || isOpen((m as { method?: unknown }).method))) return null;
  const out: unknown[] = [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    const r = m as { id?: unknown; method?: unknown };
    if (typeof r.method !== 'string' || r.id === undefined || r.id === null) continue; // notifications and responses get no reply
    if (isOpen(r.method)) continue;
    out.push({ jsonrpc: '2.0', id: r.id, error: { code: -32001, message, data: { signup: KEY_SIGNUP_URL, docs: `${KEY_SIGNUP_URL}#mcp` } } });
  }
  return out;
}

/** best_firms was renamed rank_firms (6 Dec 2026); API-key clients may still call the old name until then. */
export const BEST_FIRMS_ALIAS_UNTIL = Date.parse('2027-01-05T00:00:00Z');

/** Rewrites tools/call best_firms to rank_firms in place (API-key clients only, until BEST_FIRMS_ALIAS_UNTIL). */
export function aliasOldToolNames(body: unknown, now: number = Date.now()): void {
  if (now >= BEST_FIRMS_ALIAS_UNTIL) return;
  for (const m of Array.isArray(body) ? body : [body]) {
    if (!m || typeof m !== 'object') continue;
    const r = m as { method?: unknown; params?: { name?: unknown } };
    if (r.method === 'tools/call' && r.params && typeof r.params === 'object' && r.params.name === 'best_firms') r.params.name = 'rank_firms';
  }
}

/** Tool error results for every tools/call in a body (a Pro-only tool on a free OAuth connection). */
function proToolReplies(body: unknown, text: string): unknown[] {
  const msgs = Array.isArray(body) ? body : [body];
  const out: unknown[] = [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    const r = m as { id?: unknown; method?: unknown };
    if (r.method === 'tools/call' && r.id !== undefined && r.id !== null) out.push({ jsonrpc: '2.0', id: r.id, result: { content: [{ type: 'text', text }], isError: true } });
  }
  return out;
}

/** JSON-RPC tools/call names in a request body (single message or batch). */
export function calledTools(body: unknown): string[] {
  const msgs = Array.isArray(body) ? body : [body];
  const out: string[] = [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    const r = m as { method?: unknown; params?: { name?: unknown } };
    if (r.method === 'tools/call' && typeof r.params?.name === 'string') out.push(r.params.name);
  }
  return out;
}

/** initialize messages (clientInfo, protocolVersion) in a request body (single message or batch). */
export function initializeParams(body: unknown): Array<{ clientInfo: unknown; protocolVersion: unknown }> {
  const msgs = Array.isArray(body) ? body : [body];
  const out: Array<{ clientInfo: unknown; protocolVersion: unknown }> = [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    const r = m as { method?: unknown; params?: { clientInfo?: unknown; protocolVersion?: unknown } };
    if (r.method === 'initialize') out.push({ clientInfo: r.params?.clientInfo, protocolVersion: r.params?.protocolVersion });
  }
  return out;
}

/** GET {apiUrl}/api/key with the key: 200 = valid key (plan "free" or Pro), 401 = unknown key, 403 = no Pro (older API); anything else = unavailable. */
export function apiKeyChecker(apiUrl: string, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): (key: string) => Promise<KeyVerdict> {
  const cache = new Map<string, { v: KeyVerdict; exp: number }>();
  const base = apiUrl.replace(/\/+$/, '');
  return async (key) => {
    const h = createHash('sha256').update(key).digest('hex');
    const hit = cache.get(h);
    if (hit && hit.exp > now()) return hit.v;
    let v: KeyVerdict;
    try {
      const res = await fetchImpl(`${base}/api/key`, { headers: { 'x-api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(5_000) });
      if (res.status === 200) {
        const body = (await res.json().catch(() => ({}))) as { plan?: unknown };
        v = body.plan === 'free' ? 'free' : 'ok';
      } else {
        v = res.status === 401 ? 'invalid' : res.status === 403 ? 'not_pro' : 'unavailable';
      }
    } catch {
      v = 'unavailable';
    }
    if (v !== 'unavailable') {
      cache.set(h, { v, exp: now() + 60_000 });
      if (cache.size > 10_000) cache.clear();
    }
    return v;
  };
}

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, authorization, x-api-key, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-expose-headers': 'mcp-session-id, mcp-protocol-version, retry-after, www-authenticate, x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset',
  'access-control-max-age': '86400',
};

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json', ...CORS_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

const rpcError = (code: number, message: string) => ({ jsonrpc: '2.0', error: { code, message }, id: null });

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const h = (n: string) => { const v = req.headers[n]; return (Array.isArray(v) ? v[0] : v)?.trim(); };
    const cf = h('cf-connecting-ip');
    if (cf) return cf;
    const real = h('x-real-ip');
    if (real) return real;
    const xff = h('x-forwarded-for');
    if (xff) return xff.split(',').map((s) => s.trim()).filter(Boolean).at(-1) ?? 'unknown';
  }
  return req.socket.remoteAddress ?? 'unknown';
}

class BodyTooLarge extends Error {}

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = chunk as Buffer;
    size += b.length;
    if (size > max) throw new BodyTooLarge('body too large');
    chunks.push(b);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : undefined;
}

export function createMcpHttpServer(opts: HttpOptions = {}): Server {
  const env = opts.server ?? configFromEnv();
  const base: ServerConfig = env.offers || !env.affiliatesFile ? env : { ...env, offers: new FileOffers(env.affiliatesFile, env.siteUrl ?? DEFAULT_SITE_URL) };
  const cache = new ResponseCache(opts.cacheTtlMs ?? 30_000);
  const limiter = opts.limiter ?? new RateLimiter();
  const anon = opts.anonPerMinute ?? 60;
  const keyed = opts.keyPerMinute ?? 600;
  const trustProxy = opts.trustProxy ?? true;
  const maxBody = opts.maxBodyBytes ?? 1_000_000;
  const log = opts.log ?? ((m: string) => console.error(m));
  const requireKey = opts.requireKey ?? true;
  const checkKey = opts.checkKey ?? apiKeyChecker(base.apiUrl ?? DEFAULT_SITE_URL, base.fetch ?? fetch);
  const usage = opts.usage;
  const oauth = opts.oauth ?? { publicUrl: base.siteUrl ?? DEFAULT_SITE_URL };
  const header = (req: IncomingMessage, n: string) => { const v = req.headers[n]; return Array.isArray(v) ? v[0] : v; };
  const country = (req: IncomingMessage) => (trustProxy ? header(req, 'cf-ipcountry') : undefined);

  return createHttpServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, CORS_HEADERS); res.end(); return; }
      if (path === '/healthz' || path === '/mcp/healthz') {
        sendJson(res, 200, { ok: true, name: 'fundedlytics-mcp', version: VERSION });
        return;
      }
      // OAuth discovery (RFC 9728) for ChatGPT and other MCP clients; the authorization server is the hub.
      if (RESOURCE_METADATA_PATHS.has(path ?? '') && (req.method === 'GET' || req.method === 'HEAD')) {
        sendJson(res, 200, protectedResourceMetadata(oauth), { 'cache-control': 'public, max-age=3600' });
        return;
      }
      if (path === APPS_CHALLENGE_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
        if (!oauth.appsChallenge) {
          sendJson(res, 404, { error: 'not_found' });
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end(oauth.appsChallenge);
        return;
      }
      if (path !== '/mcp' && path !== '/mcp/') {
        sendJson(res, 404, { error: 'not_found', message: 'MCP endpoint is POST /mcp' });
        return;
      }
      if (req.method !== 'POST') {
        // Stateless server: no standalone SSE stream (GET) and no sessions to delete (DELETE).
        sendJson(res, 405, rpcError(-32000, 'Method not allowed. Use POST /mcp (stateless Streamable HTTP).'), { allow: 'POST, OPTIONS' });
        return;
      }

      const rawKey = req.headers['x-api-key'];
      const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
      // ?key= is no longer read (6 Dec 2026: no client used it); keys go in a header.
      const apiKey = (Array.isArray(rawKey) ? rawKey[0] : rawKey)?.trim() || bearer || undefined;
      const ip = clientIp(req, trustProxy);
      const limit = apiKey ? keyed : anon;
      let rl = limiter.check(`ip:${ip}:${apiKey ? 'k' : 'a'}`, limit);
      if (rl.allowed && apiKey) {
        const keyId = createHash('sha256').update(apiKey).digest('hex').slice(0, 24);
        rl = limiter.check(`key:${keyId}`, keyed);
      }
      const rlHeaders = {
        'x-ratelimit-limit': String(rl.limit),
        'x-ratelimit-remaining': String(rl.remaining),
        'x-ratelimit-reset': String(rl.resetSeconds),
      };
      if (!rl.allowed) {
        if (apiKey) usage?.limit(apiKey);
        sendJson(res, 429, rpcError(-32000, `Rate limit exceeded (${rl.limit} requests/minute${apiKey ? '' : ' without an API key'}). Retry in ${rl.resetSeconds}s.`), {
          ...rlHeaders, 'retry-after': String(rl.resetSeconds),
        });
        return;
      }
      let body: unknown;
      try {
        body = await readJson(req, maxBody);
      } catch (e) {
        if (e instanceof BodyTooLarge) sendJson(res, 413, rpcError(-32600, 'Request body too large'), rlHeaders);
        else sendJson(res, 400, rpcError(-32700, 'Parse error: invalid JSON'), rlHeaders);
        return;
      }

      let freeKey = false;
      if (requireKey && !apiKey) {
        // Keyless: handshake and discovery pass (200, so directories and clients that probe the handshake see a working
        // server); a tools/call or other gated request gets 401 with the Bearer challenge, which starts OAuth sign-in
        // in ChatGPT, Claude and other MCP clients (RFC 9728), and a body that links to the API key page.
        const queryKey = new URL(req.url ?? '/', 'http://x').searchParams.has('key');
        const message = queryKey ? `${QUERY_KEY_REMOVED} ${MCP_FREE_KEY_NEEDED}` : MCP_FREE_KEY_NEEDED;
        const replies = keylessReplies(body, message);
        if (replies) {
          const tools = calledTools(body);
          if (tools.length) usage?.keyless(ip, tools[0], header(req, 'user-agent'), country(req));
          const challenge = { 'www-authenticate': `${bearerChallenge(oauth)}, ApiKey header="X-API-Key"` };
          const err = rpcError(-32001, message);
          sendJson(res, 401, replies.length ? (Array.isArray(body) ? replies : replies[0]) : err, { ...rlHeaders, ...challenge });
          return;
        }
      } else if (requireKey && apiKey) {
        const verdict = await checkKey(apiKey);
        freeKey = verdict === 'free';
        if (verdict === 'invalid') {
          // Expired, revoked or unknown: the Bearer challenge sends OAuth clients back through sign-in (RFC 9728);
          // the ApiKey challenge stays for API key users.
          const isToken = apiKey.startsWith(OAUTH_ACCESS_PREFIX);
          const msg = isToken ? 'The Fundedlytics access token is expired or revoked. Sign in again.' : 'Invalid API key. ' + MCP_KEY_REQUIRED;
          sendJson(res, 401, rpcError(-32001, msg), {
            ...rlHeaders,
            'www-authenticate': `${bearerChallenge(oauth, 'invalid_token', isToken ? 'expired or revoked token' : 'invalid credentials')}, ApiKey header="X-API-Key"`,
          });
          return;
        }
        if (verdict === 'not_pro') {
          sendJson(res, 403, rpcError(-32001, MCP_PRO_REQUIRED), rlHeaders);
          return;
        }
        if (verdict === 'unavailable') {
          sendJson(res, 503, rpcError(-32000, 'API key check unavailable, retry shortly.'), { ...rlHeaders, 'retry-after': '10' });
          return;
        }
      }
      for (const [k, v] of Object.entries({ ...CORS_HEADERS, ...rlHeaders })) res.setHeader(k, v);

      if (freeKey) {
        const pro = calledTools(body).find((t) => PRO_ONLY_TOOLS.has(t));
        if (pro) {
          if (apiKey?.startsWith(OAUTH_ACCESS_PREFIX)) {
            // OAuth connections (ChatGPT): a tool error the model can read, worded without an upgrade pitch.
            const replies = proToolReplies(body, mcpToolNotInPlan(pro));
            if (replies.length) {
              sendJson(res, 200, Array.isArray(body) ? replies : replies[0]);
              return;
            }
          }
          sendJson(res, 403, rpcError(-32001, mcpToolProRequired(pro)));
          return;
        }
      }

      if (usage?.enabled) {
        try {
          for (const p of initializeParams(body)) usage.init({ clientInfo: p.clientInfo, protocol: p.protocolVersion, key: apiKey, ip, country: country(req) });
          if (apiKey) for (const t of calledTools(body)) usage.call(apiKey, t, header(req, 'user-agent'));
        } catch { /* usage reporting never breaks a request */ }
      }

      // API-key clients keep the full output and the old best_firms name; OAuth connections and keyless discovery get
      // directory-safe output (directory.ts).
      const directory = apiKey ? apiKey.startsWith(OAUTH_ACCESS_PREFIX) : requireKey;
      if (!directory) aliasOldToolNames(body);
      // Keyless requests that got this far only list or handshake; never lend them the server's own key.
      const server = createServer({ ...base, apiKey: apiKey ?? (requireKey ? undefined : base.apiKey), cache, directory });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      log(`[mcp] error handling ${req.method} ${path}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
      sendJson(res, 500, rpcError(-32603, 'Internal server error'));
    }
  });
}

function intEnv(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
}

export function main(): Server {
  const port = intEnv('PORT', 3163);
  const host = process.env.HOST?.trim() || '0.0.0.0';
  const usage = UsageReporter.fromEnv();
  const srv = createMcpHttpServer({
    anonPerMinute: intEnv('MCP_RATE_LIMIT_ANON', 60),
    keyPerMinute: intEnv('MCP_RATE_LIMIT_KEY', 600),
    trustProxy: process.env.MCP_TRUST_PROXY !== '0',
    cacheTtlMs: intEnv('MCP_CACHE_TTL_MS', 30_000),
    requireKey: process.env.MCP_REQUIRE_KEY !== '0',
    usage,
    oauth: oauthResourceFromEnv(),
  });
  srv.listen(port, host, () => console.error(`fundedlytics-mcp ${VERSION} listening on http://${host}:${port}/mcp`));
  const stop = () => { void usage.close(); srv.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return srv;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
