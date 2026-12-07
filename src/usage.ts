// Developer usage for the hub's Telegram admin feed ("Developers" topic, hub/src/admin/developers.ts).
//
// Fire and forget: events and counts are queued in memory and POSTed to {HUB_URL}/hub/admin/usage with the hub
// service token every few seconds. A failed post is dropped (logged once a minute at most); nothing here ever slows
// or fails an MCP request. Off unless both HUB_URL and HUB_SERVICE_TOKEN are set.
//
// Privacy: the client IP never leaves this process. It is turned into an HMAC (keyed with the service token) that the
// hub only uses to dedupe keyless leads per day; the country comes from Cloudflare's CF-IPCountry header.
import { createHash, createHmac } from 'node:crypto';

export type UsageEvent =
  | { kind: 'mcp_init'; client?: { name?: string; version?: string }; key?: string; protocol?: string; country?: string; ipHash?: string }
  | { kind: 'mcp_call'; key: string; tool: string; ua?: string }
  | { kind: 'mcp_keyless_call'; ipHash: string; tool?: string; ua?: string; country?: string }
  | { kind: 'limit'; key: string; scope: 'minute' | 'daily'; via: 'mcp'; path?: string };

export interface UsageReporterOptions {
  hubUrl?: string | undefined;
  token?: string | undefined;
  fetch?: typeof fetch;
  now?: () => number;
  flushMs?: number;
  log?: (msg: string) => void;
}

const MAX_EVENTS = 200;
const cut = (s: unknown, n: number): string | undefined => (typeof s === 'string' && s.trim() ? s.trim().slice(0, n) : undefined);
const toolName = (t: string) => (/^[A-Za-z0-9_]{1,60}$/.test(t) ? t : 'other');

export class UsageReporter {
  readonly enabled: boolean;
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly flushMs: number;
  private readonly log: (msg: string) => void;
  private events: UsageEvent[] = [];
  private counts = new Map<string, number>();
  /** Local per-day dedupe (the hub dedupes too); keeps the hub from hearing the same first-of-day event twice. */
  private seen = new Set<string>();
  private seenDay = '';
  private timer: NodeJS.Timeout | null = null;
  private lastErrorLog = 0;
  /** Bodies posted (tests). */
  readonly posted: unknown[] = [];

  constructor(opts: UsageReporterOptions = {}) {
    this.url = `${(opts.hubUrl ?? '').replace(/\/+$/, '')}/hub/admin/usage`;
    this.token = opts.token?.trim() ?? '';
    this.enabled = !!opts.hubUrl && !!this.token;
    this.fetchImpl = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.flushMs = opts.flushMs ?? 5_000;
    this.log = opts.log ?? ((m) => console.error(m));
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): UsageReporter {
    return new UsageReporter({ hubUrl: env.HUB_URL?.trim(), token: env.HUB_SERVICE_TOKEN });
  }

  /** Opaque per-IP id for dedupe (HMAC with the service token; never reversible to the IP without it). */
  ipHash(ip: string): string {
    return createHmac('sha256', this.token || 'none').update(ip).digest('hex').slice(0, 16);
  }

  private once(id: string): boolean {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.seenDay) {
      this.seen.clear();
      this.seenDay = day;
    }
    if (this.seen.has(id)) return false;
    if (this.seen.size > 50_000) this.seen.clear();
    this.seen.add(id);
    return true;
  }

  private push(e: UsageEvent): void {
    if (this.events.length >= MAX_EVENTS) this.events.shift();
    this.events.push(e);
    this.schedule();
  }

  count(name: string, by = 1): void {
    if (!this.enabled) return;
    this.counts.set(name, (this.counts.get(name) ?? 0) + by);
    this.schedule();
  }

  /** initialize: every one counts as a session; the hub posts the first per client and key (or IP) a day. */
  init(p: { clientInfo: unknown; protocol: unknown; key?: string | undefined; ip: string; country?: string | undefined }): void {
    if (!this.enabled) return;
    try {
      this.count('mcp:sessions');
      if (!p.key) this.count('mcp:sessions_anon');
      const ci = (p.clientInfo && typeof p.clientInfo === 'object' ? p.clientInfo : {}) as { name?: unknown; version?: unknown };
      const name = cut(ci.name, 80);
      const ipHash = this.ipHash(p.ip);
      const who = p.key ? keyTag(p.key) : ipHash;
      if (!this.once(`init:${(name ?? '').toLowerCase()}:${who}`)) return;
      const client = { ...(name ? { name } : {}), ...(cut(ci.version, 40) ? { version: cut(ci.version, 40)! } : {}) };
      this.push({
        kind: 'mcp_init',
        ...(Object.keys(client).length ? { client } : {}),
        ...(p.key ? { key: p.key } : { ipHash }),
        ...(cut(p.protocol, 20) ? { protocol: cut(p.protocol, 20)! } : {}),
        ...(cut(p.country, 4) ? { country: cut(p.country, 4)! } : {}),
      });
    } catch {
      /* never break a request */
    }
  }

  /** A served keyed tools/call: counted per tool; the hub posts the first per key a day. */
  call(key: string, tool: string, ua?: string): void {
    if (!this.enabled) return;
    const t = toolName(tool);
    this.count(`mcp:call:${t}`);
    this.count('mcp:call:key');
    if (!this.once(`call:${keyTag(key)}`)) return;
    this.push({ kind: 'mcp_call', key, tool: t, ...(cut(ua, 200) ? { ua: cut(ua, 200)! } : {}) });
  }

  /** A keyless tools/call that got the "get a free key" answer: a lead, at most one per IP a day. */
  keyless(ip: string, tool: string | undefined, ua?: string, country?: string): void {
    if (!this.enabled) return;
    this.count('mcp:call:anon');
    const ipHash = this.ipHash(ip);
    if (!this.once(`keyless:${ipHash}`)) return;
    this.push({
      kind: 'mcp_keyless_call',
      ipHash,
      ...(tool ? { tool: toolName(tool) } : {}),
      ...(cut(ua, 200) ? { ua: cut(ua, 200)! } : {}),
      ...(cut(country, 4) ? { country: cut(country, 4)! } : {}),
    });
  }

  /** A keyed request refused by the MCP server's own per-key rate limit. */
  limit(key: string): void {
    if (!this.enabled || !this.once(`limit:${keyTag(key)}`)) return;
    this.push({ kind: 'limit', key, scope: 'minute', via: 'mcp' });
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.flushMs);
    this.timer.unref();
  }

  /** Posts everything queued. Never throws. */
  async flush(): Promise<void> {
    if (!this.enabled || (!this.events.length && !this.counts.size)) return;
    const body = { source: 'mcp' as const, events: this.events, counts: Object.fromEntries(this.counts) };
    this.events = [];
    this.counts = new Map();
    try {
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      });
      this.posted.push(body);
      if (!res.ok) this.warn(`hub answered ${res.status}`);
    } catch (err) {
      this.warn(err instanceof Error ? err.message : String(err));
    }
  }

  private warn(msg: string): void {
    if (this.now() - this.lastErrorLog < 60_000) return;
    this.lastErrorLog = this.now();
    this.log(`[mcp] usage report to the hub failed: ${msg}`);
  }

  async close(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.flush();
  }
}

/** Short, non-reversible tag of a key for local dedupe ids (the key itself is only sent to the hub). */
function keyTag(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}
