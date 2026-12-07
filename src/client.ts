// Thin, typed client for the Fundedlytics public read API (https://fundedlytics.com/api).
import * as z from 'zod';
import {
  CheckRulesResultSchema, CostToFundedResultSchema, DailyPointSchema, FirmDetailSchema, FirmRulesSchema, FirmStatsSchema, PayoutCalendarResultSchema,
  PayoutSchema, PayoutsSinceSchema, RuleChangeSchema, SummarySchema,
  type CheckRulesResult, type CostToFundedResult, type DailyPoint, type FirmDetail, type FirmRules, type FirmStats, type Payout, type PayoutCalendarResult,
  type PayoutsSince, type RuleChange, type Summary,
} from './schemas.ts';
import { ConditionsSummarySchema, DealSchema, FirmConditionsSchema, LaunchSchema, type ConditionsSummary, type Deal, type FirmConditions, type Launch } from './catalog.ts';
import { FirmHealthSchema, type FirmHealth } from './health.ts';
import { VERSION } from './version.ts';

export type ApiErrorCode = 'not_found' | 'bad_request' | 'unauthorized' | 'rate_limited' | 'upstream_error' | 'unavailable' | 'bad_response';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number | null;
  readonly url: string;
  readonly retryAfterSeconds: number | null;

  constructor(code: ApiErrorCode, message: string, opts: { status?: number | null; url: string; retryAfterSeconds?: number | null }) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = opts.status ?? null;
    this.url = opts.url;
    this.retryAfterSeconds = opts.retryAfterSeconds ?? null;
  }
}

export interface ClientOptions {
  /** Base URL of the site/API host, e.g. https://fundedlytics.com (paths add /api/...). */
  baseUrl?: string;
  /** Fundedlytics API key (free account key or Pro), sent as X-API-Key. Required for https://fundedlytics.com/api since 3 Dec 2026. */
  apiKey?: string | undefined;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Optional shared GET cache (hosted server). */
  cache?: ResponseCache | undefined;
  userAgent?: string;
}

export const DEFAULT_BASE_URL = 'https://fundedlytics.com';

type Query = Record<string, string | number | undefined | null>;

export class FundedlyticsClient {
  readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly cache: ResponseCache | undefined;
  private readonly userAgent: string;

  constructor(opts: ClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.cache = opts.cache;
    this.userAgent = opts.userAgent ?? `fundedlytics-mcp/${VERSION}`;
  }

  summary(): Promise<Summary> { return this.get('/api/summary', {}, SummarySchema); }
  firms(): Promise<FirmStats[]> { return this.get('/api/firms', {}, z.array(FirmStatsSchema)); }
  firm(slug: string): Promise<FirmDetail> { return this.get(`/api/firms/${enc(slug)}`, {}, FirmDetailSchema); }
  firmPayouts(slug: string, q: { limit?: number; before?: string; order?: 'recent' | 'largest' } = {}): Promise<Payout[]> {
    return this.get(`/api/firms/${enc(slug)}/payouts`, q, z.array(PayoutSchema));
  }
  firmDaily(slug: string, days?: number): Promise<DailyPoint[]> { return this.get(`/api/firms/${enc(slug)}/daily`, { days }, z.array(DailyPointSchema)); }
  latestPayouts(limit?: number): Promise<Payout[]> { return this.get('/api/payouts/latest', { limit }, z.array(PayoutSchema)); }
  payoutsSince(cursor: number, limit?: number): Promise<PayoutsSince> { return this.get('/api/payouts/since', { cursor, limit }, PayoutsSinceSchema); }
  walletPayouts(address: string, q: { limit?: number; before?: string } = {}): Promise<Payout[]> {
    return this.get(`/api/wallets/${enc(address)}/payouts`, q, z.array(PayoutSchema));
  }
  rules(): Promise<FirmRules[]> { return this.get('/api/rules', {}, z.array(FirmRulesSchema)); }
  firmRules(slug: string): Promise<FirmRules> { return this.get(`/api/rules/${enc(slug)}`, {}, FirmRulesSchema); }
  ruleChanges(q: { firm?: string; since?: string; limit?: number } = {}): Promise<RuleChange[]> { return this.get('/api/rule-changes', q, z.array(RuleChangeSchema)); }

  /** Live firm promotions (curated, watcher and promo-email deals); firm codes are left out where Fundedlytics has its own. */
  deals(q: { status?: 'active' | 'expired' | 'all'; firm?: string; limit?: number } = {}): Promise<Deal[]> { return this.get('/api/deals', q, z.array(DealSchema)); }
  launches(q: { firm?: string; asset?: string; kind?: string; since?: string; limit?: number } = {}): Promise<Launch[]> { return this.get('/api/launches', q, z.array(LaunchSchema)); }
  conditions(): Promise<ConditionsSummary[]> { return this.get('/api/conditions', {}, z.array(ConditionsSummarySchema)); }
  conditionsFor(slug: string): Promise<FirmConditions> { return this.get(`/api/conditions/${enc(slug)}`, {}, FirmConditionsSchema); }
  firmHealth(slug: string): Promise<FirmHealth> { return this.get(`/api/firms/${enc(slug)}/health`, {}, FirmHealthSchema); }

  /** POST /api/tools/check-rules (trade lists are too long for a URL). */
  checkRules(body: Record<string, unknown>): Promise<CheckRulesResult> { return this.post('/api/tools/check-rules', body, CheckRulesResultSchema); }
  payoutCalendar(q: Query): Promise<PayoutCalendarResult> { return this.get('/api/tools/payout-calendar', q, PayoutCalendarResultSchema); }
  costToFunded(q: Query): Promise<CostToFundedResult> { return this.get('/api/tools/cost-to-funded', q, CostToFundedResultSchema); }

  url(path: string, query: Query = {}): string {
    const u = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    return u.toString();
  }

  /** GET a JSON endpoint; with a schema the response is validated (unknown extra fields are kept). */
  async get<T>(path: string, query: Query = {}, schema?: z.ZodType<T>): Promise<T> {
    const url = this.url(path, query);
    const cached = this.cache?.get(url);
    if (cached !== undefined) return cached as T;
    const body = await this.send<T>(url, {}, schema);
    this.cache?.set(url, body);
    return body;
  }

  /** POST a JSON body; never cached. */
  post<T>(path: string, payload: unknown, schema?: z.ZodType<T>): Promise<T> {
    return this.send(this.url(path), { method: 'POST', body: JSON.stringify(payload), contentType: 'application/json' }, schema);
  }

  private async send<T>(url: string, init: { method?: string; body?: string; contentType?: string }, schema?: z.ZodType<T>): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': this.userAgent };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    if (init.contentType) headers['content-type'] = init.contentType;

    let res: Response;
    try {
      res = await this.fetchImpl(url, { headers, method: init.method ?? 'GET', ...(init.body !== undefined ? { body: init.body } : {}), signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new ApiError('unavailable', timeout ? `Fundedlytics API timed out after ${this.timeoutMs} ms` : `Fundedlytics API unreachable: ${errMsg(err)}`, { url });
    }

    const text = await res.text();
    let body: unknown = undefined;
    try { body = text ? JSON.parse(text) : undefined; } catch { /* non-JSON */ }

    if (!res.ok) throw toApiError(res, body, url);
    if (body === undefined) throw new ApiError('bad_response', 'Fundedlytics API returned a non-JSON response', { status: res.status, url });
    if (schema) {
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        throw new ApiError('bad_response', `Fundedlytics API returned data in an unexpected shape: ${z.prettifyError(parsed.error).slice(0, 500)}`, { status: res.status, url });
      }
    }
    return body as T;
  }
}

function toApiError(res: Response, body: unknown, url: string): ApiError {
  const detail = extractMessage(body);
  const retryHeader = res.headers.get('retry-after');
  const retryAfterSeconds = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : null;
  const s = res.status;
  if (s === 404) return new ApiError('not_found', detail ?? 'Not found', { status: s, url });
  if (s === 401 || s === 403) return new ApiError('unauthorized', detail ?? 'API key rejected. The Fundedlytics API needs an API key (FUNDEDLYTICS_API_KEY): free with a free account at https://fundedlytics.com/account#keys, Pro for every endpoint.', { status: s, url });
  if (s === 429) {
    return new ApiError('rate_limited', `Rate limit reached${retryAfterSeconds !== null ? `; retry after ${retryAfterSeconds}s` : ''}. Retry later.`, { status: s, url, retryAfterSeconds });
  }
  if (s >= 400 && s < 500) return new ApiError('bad_request', detail ?? `Bad request (HTTP ${s})`, { status: s, url });
  return new ApiError('upstream_error', `Fundedlytics API error (HTTP ${s})${detail ? `: ${detail}` : ''}`, { status: s, url });
}

function extractMessage(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    for (const k of ['message', 'error']) if (typeof b[k] === 'string' && b[k]) return b[k] as string;
  }
  return null;
}

function enc(s: string): string { return encodeURIComponent(s.trim()); }
function errMsg(e: unknown): string { return e instanceof Error ? e.message : String(e); }

/** Tiny TTL + size-bounded cache for public GET responses. */
export class ResponseCache {
  private readonly map = new Map<string, { at: number; value: unknown }>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;

  constructor(ttlMs = 30_000, max = 500, now: () => number = Date.now) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
  }

  get(key: string): unknown {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) { this.map.delete(key); return undefined; }
    return hit.value;
  }

  set(key: string, value: unknown): void {
    if (this.ttlMs <= 0) return;
    this.map.delete(key);
    this.map.set(key, { at: this.now(), value });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
}
