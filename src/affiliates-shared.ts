// Affiliate links and codes (affiliates file v2): the same rules the Fundedlytics site and API use.
// Vendored copy, kept in sync with the Fundedlytics site. No imports, no runtime dependencies.
//
// Rules:
// - Every firm link goes through fundedlytics.com/go/<slug>. With a tracked link the route uses it; without one it
//   falls back to the firm's own site. Deep links (`to`) only go to the firm's own domains: never an open redirect.
// - Codes never affect ranking, scores, "Best" or verdicts. Nothing in this file is read by a ranking function.
// - Only our code is shown, never a firm's public code in its place.
// - Per-firm `allow` flags switch placements off (terms of the firm's programme).

export type LinkMode = 'tracked' | 'param' | 'code' | 'none';
export type Programme = 'active' | 'pending' | 'none';
/** What an API / MCP caller sees: the link carries attribution, the code does, both, or neither (plain link). */
export type PublicMode = 'link' | 'code' | 'both' | 'none';

/** Placement switches a firm's terms can turn off. Unlisted keys default to allowed. */
export const ALLOW_KEYS = [
  'site', 'deals_index', 'seo_discount', 'extension', 'llms', 'email', 'telegram', 'discord', 'x', 'mcp', 'api', 'ai_chat',
] as const;
export type AllowKey = (typeof ALLOW_KEYS)[number];

export interface AffiliateEntry {
  slug: string;
  programme: Programme;
  linkMode: LinkMode;
  /** Tracked URL from the firm's programme (https, on the firm's own domains). Null for code-only firms. */
  url: string | null;
  /** linkMode "param": query parameter appended to any page on the firm's domains. */
  refParam: { name: string; value: string } | null;
  /** Our code, null for link-only firms. */
  code: string | null;
  /** The tracked link fills the code in at checkout, so no copy step is needed. */
  codeAutoApplies: boolean;
  discountPct: number | null;
  /** Filled only after the code was seen working at checkout; never guessed. */
  discountText: string;
  /** The discount figure was seen at checkout. Without it no figure is shown anywhere, only "Use code X at checkout". */
  discountVerified: boolean;
  /** Our code tracks the firm's current public promo. */
  mirrorsFirmPromo: boolean;
  checkedAt: string | null;
  terms: string | null;
  expires: string | null;
  allow: Partial<Record<AllowKey, boolean>>;
  /** false: never print the code anywhere (firm bans public codes). */
  publicCode: boolean;
  /** Firm-mandated disclosure shown beside its code or link. */
  extraDisclosure: string | null;
  notes: string | null;
  addedAt: string;
}

/** Shown beside every list of firm links, every code and in every API / MCP affiliate object. */
export const DISCLOSURE = 'Links to firms may be affiliate links: Fundedlytics may earn a commission at no extra cost to you. It never affects rankings, scores or verdicts.';

/** Short form for tight spots (sticky bar, table footers). */
export const DISCLOSURE_SHORT = 'Links to firms may be affiliate links. It never affects our rankings.';

export const SITE_URL = 'https://fundedlytics.com';

/** Channel tags for ?src=. Short aliases map to the stored placement name. */
export const SRC_ALIASES: Readonly<Record<string, string>> = { ext: 'extension', tg: 'telegram' };

export function normalizeSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  const s = src.trim().toLowerCase();
  return SRC_ALIASES[s] ?? s;
}

const SLUG_RE = /^[a-z0-9-]{1,64}$/;
const isStr = (v: unknown): v is string => typeof v === 'string';
const strOrNull = (v: unknown): string | null => (isStr(v) && v.trim() ? v.trim() : null);

/**
 * One entry from the file, v2 or the old v1 shape ({slug, code, url, active, ...}). Returns null when the entry is
 * unusable; a bad entry never hides the others.
 */
export function parseEntry(raw: unknown): AffiliateEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const x = raw as Record<string, unknown>;
  if (!isStr(x.slug) || !SLUG_RE.test(x.slug)) return null;
  const url = strOrNull(x.url);
  if (url !== null && !/^https:\/\//.test(url)) return null;
  const code = strOrNull(x.code);
  const v1 = typeof x.active === 'boolean' && x.programme === undefined;
  const programme: Programme = v1 ? (x.active ? 'active' : 'pending') : x.programme === 'active' || x.programme === 'pending' ? x.programme : 'none';
  let linkMode: LinkMode;
  if (x.linkMode === 'tracked' || x.linkMode === 'param' || x.linkMode === 'code' || x.linkMode === 'none') linkMode = x.linkMode;
  else linkMode = url ? 'tracked' : code ? 'code' : 'none';
  if ((linkMode === 'tracked') && !url) return null;
  const rp = x.refParam as Record<string, unknown> | null | undefined;
  const refParam = rp && isStr(rp.name) && isStr(rp.value) && rp.name && rp.value ? { name: rp.name, value: rp.value } : null;
  if (linkMode === 'param' && !refParam) return null;
  if (linkMode === 'code' && !code) return null;
  const allow: Partial<Record<AllowKey, boolean>> = {};
  if (x.allow && typeof x.allow === 'object') {
    for (const k of ALLOW_KEYS) {
      const v = (x.allow as Record<string, unknown>)[k];
      if (typeof v === 'boolean') allow[k] = v;
    }
  }
  return {
    slug: x.slug,
    programme,
    linkMode,
    url,
    refParam,
    code,
    codeAutoApplies: x.codeAutoApplies === true,
    discountPct: typeof x.discountPct === 'number' && x.discountPct > 0 && x.discountPct < 100 ? x.discountPct : null,
    discountText: isStr(x.discountText) ? x.discountText.trim() : '',
    discountVerified: v1 || x.discountVerified === true,
    mirrorsFirmPromo: x.mirrorsFirmPromo === true,
    checkedAt: strOrNull(x.checkedAt),
    terms: strOrNull(x.terms),
    expires: strOrNull(x.expires),
    allow,
    publicCode: x.publicCode !== false,
    extraDisclosure: strOrNull(x.extraDisclosure),
    notes: strOrNull(x.notes),
    addedAt: isStr(x.addedAt) ? x.addedAt : '',
  };
}

/** The whole file. Not an array = no entries. First entry per slug wins. */
export function parseAffiliates(raw: unknown): AffiliateEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AffiliateEntry[] = [];
  for (const r of raw) {
    const e = parseEntry(r);
    if (e && !seen.has(e.slug)) {
      seen.add(e.slug);
      out.push(e);
    }
  }
  return out;
}

/** Programme active and not expired. */
export function isLiveEntry(e: Pick<AffiliateEntry, 'programme' | 'expires'>, nowMs: number): boolean {
  if (e.programme !== 'active') return false;
  return !(e.expires && Date.parse(e.expires) <= nowMs);
}

export function allowed(e: Pick<AffiliateEntry, 'allow'>, placement: string | null | undefined): boolean {
  const key = normalizeSrc(placement);
  if (!key) return true;
  const map: Record<string, AllowKey> = {
    firm_hero: 'site', firm_sticky: 'site', firms_table: 'site', rules: 'site', compare: 'site', home: 'site', firm_deals: 'site',
    source: 'site', rule_change: 'site', other: 'site', deals_index: 'deals_index', extension: 'extension', email: 'email',
    telegram: 'telegram', discord: 'discord', x: 'x', mcp: 'mcp', api: 'api', ai_chat: 'ai_chat', llms: 'llms', seo_discount: 'seo_discount',
  };
  const k = map[key];
  if (!k) return true;
  return e.allow[k] !== false;
}

const DAY_MS = 86_400_000;
/** Over this many days since the last checkout check, the line says "confirm at checkout". */
export const CHECK_STALE_DAYS = 14;
/** Over this many days the code stops showing until someone checks it again. */
export const CHECK_EXPIRED_DAYS = 30;

/** Whole days since `checkedAt`, or null when it was never set or does not parse. */
export function checkedAgeDays(e: Pick<AffiliateEntry, 'checkedAt'>, nowMs: number): number | null {
  if (!e.checkedAt) return null;
  const t = Date.parse(e.checkedAt);
  return Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / DAY_MS)) : null;
}

/** "checked 3 Dec", or "checked 20 Nov, confirm at checkout" past CHECK_STALE_DAYS. Null without a date. */
export function checkedLabel(e: Pick<AffiliateEntry, 'checkedAt'>, nowMs: number): string | null {
  const age = checkedAgeDays(e, nowMs);
  if (age === null || !e.checkedAt) return null;
  const d = new Date(Date.parse(e.checkedAt));
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
  return age > CHECK_STALE_DAYS ? `checked ${day}, confirm at checkout` : `checked ${day}`;
}

/** The code we may print for this placement, or null (none, banned publicly, switched off here, or not checked for 30 days). */
export function publicCode(e: AffiliateEntry | null | undefined, placement: string | null | undefined, nowMs: number): string | null {
  if (!e || !e.code || !e.publicCode || !isLiveEntry(e, nowMs) || !allowed(e, placement)) return null;
  const age = checkedAgeDays(e, nowMs);
  if (age !== null && age > CHECK_EXPIRED_DAYS) return null;
  return e.code;
}

/** "5% off" or the checked discount text, only when the figure was verified at checkout; else null. */
export function discountLabel(e: Pick<AffiliateEntry, 'discountPct' | 'discountText' | 'discountVerified'>): string | null {
  if (!e.discountVerified) return null;
  if (e.discountText) return e.discountText;
  return e.discountPct ? `${e.discountPct}% off` : null;
}

/** Neutral line for a code: "5% off with code X" when verified, else "Use code X at checkout". */
export function codeLine(e: Pick<AffiliateEntry, 'discountPct' | 'discountText' | 'discountVerified'>, code: string): string {
  const d = discountLabel(e);
  return d ? `${d} with code ${code}` : `Use code ${code} at checkout`;
}

/**
 * Firms where we print our own code: their own public codes are hidden.
 * Firms without our code keep their public codes.
 */
export function ourCodeFirms(entries: readonly AffiliateEntry[], nowMs: number, placement: string = 'site'): Set<string> {
  const out = new Set<string>();
  for (const e of entries) if (publicCode(e, placement, nowMs)) out.add(e.slug);
  return out;
}

/** A firm deal with the firm's own code taken out (code null, the code word removed from the title and marker). */
export function withoutFirmCode<T extends { code: string | null; title: string; marker?: string | null }>(d: T): T {
  if (!d.code) return d;
  const esc = d.code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const title = d.title
    .replace(new RegExp(`[,:;]?\\s*(?:with\\s+|use\\s+)?(?:promo\\s+|coupon\\s+|discount\\s+)?(?:code\\s+)?${esc}\\b`, 'gi'), '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,:;.]+/, '')
    .trim();
  const out = { ...d, code: null, title: title || d.title.replace(d.code, '').trim() };
  if (typeof d.marker === 'string' && d.marker.toUpperCase() === d.code.toUpperCase()) out.marker = null;
  return out;
}

/** True when the link itself carries our attribution (tracked URL or ref parameter). */
export function linkCarriesAttribution(e: AffiliateEntry | null | undefined, nowMs: number): boolean {
  return !!e && isLiveEntry(e, nowMs) && (e.linkMode === 'tracked' || e.linkMode === 'param');
}

export function publicMode(e: AffiliateEntry | null | undefined, placement: string | null | undefined, nowMs: number): PublicMode {
  const link = linkCarriesAttribution(e, nowMs);
  const code = publicCode(e, placement, nowMs) !== null;
  return link && code ? 'both' : link ? 'link' : code ? 'code' : 'none';
}

/** A code the visitor has to copy: code mode, or a code the link does not fill in. Null = nothing to copy. */
export function codeToCopy(e: AffiliateEntry | null | undefined, placement: string | null | undefined, nowMs: number): string | null {
  const code = publicCode(e, placement, nowMs);
  if (!code || !e) return null;
  if (e.linkMode === 'code') return code;
  return null;
}

export function goPath(slug: string, src: string, to?: string | null): string {
  const q = new URLSearchParams({ src });
  if (to) q.set('to', to);
  return `/go/${encodeURIComponent(slug)}?${q.toString()}`;
}

export function goUrl(siteUrl: string, slug: string, src: string, to?: string | null): string {
  return `${siteUrl.replace(/\/+$/, '')}${goPath(slug, src, to)}`;
}

/** The affiliate object on every firm in API and MCP results (and anywhere else a firm is handed to a third party). */
export interface AffiliateInfo {
  url: string;
  mode: PublicMode;
  code?: string;
  discount?: string;
  disclosure: string;
  /** Firm-mandated disclosure, if any, to show beside the code or link. */
  firmDisclosure?: string;
}

export function affiliateInfo(e: AffiliateEntry | null | undefined, slug: string, src: string, nowMs: number, siteUrl: string = SITE_URL): AffiliateInfo {
  const code = publicCode(e, src, nowMs);
  const out: AffiliateInfo = { url: goUrl(siteUrl, slug, src), mode: publicMode(e, src, nowMs), disclosure: DISCLOSURE };
  if (code && e) {
    out.code = code;
    const d = discountLabel(e);
    if (d) out.discount = d;
  }
  if (e && e.extraDisclosure && isLiveEntry(e, nowMs)) out.firmDisclosure = e.extraDisclosure;
  return out;
}

// ------------------------------------------------------------------ /go destination

export interface FirmSite {
  website: string | null;
  domains: string[];
}

/** https URL whose host is one of the firm's domains or a subdomain of one. */
export function onFirmDomain(url: string, domains: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  return domains.some((d) => {
    const dom = d.toLowerCase().replace(/^www\./, '');
    return host === dom || host.endsWith(`.${dom}`);
  });
}

export type GoResult =
  | { kind: 'redirect'; url: string; mode: 'tracked' | 'param' | 'plain'; deep: boolean }
  | { kind: 'copy'; url: string; code: string; deep: boolean }
  | { kind: 'error'; status: 400 | 404; message: string };

/**
 * Where /go/<slug>?to=&c= sends the visitor.
 * - No `to`: the tracked URL when the firm has one, else the firm's website.
 * - `to`: only on the firm's own domains (else 400); tracked links cannot carry attribution to a deep page, so it goes
 *   there plain (a citation must open the page it cites); `param` firms get their ref parameter appended.
 * - Code-only firms: `copy` (the interstitial page) unless `codeCopied` (c=1: our page already copied it).
 */
export function resolveGo(e: AffiliateEntry | null | undefined, firm: FirmSite | null, opts: { to?: string | null; codeCopied?: boolean; nowMs: number; placement?: string | null }): GoResult {
  if (!firm) return { kind: 'error', status: 404, message: 'Unknown firm.' };
  const live = !!e && isLiveEntry(e, opts.nowMs);
  const to = opts.to?.trim() || null;
  if (to && !onFirmDomain(to, firm.domains)) return { kind: 'error', status: 400, message: 'That link is not on this firm\'s own site.' };
  const website = firm.website && /^https?:\/\//.test(firm.website) ? firm.website : null;
  let url: string;
  let mode: 'tracked' | 'param' | 'plain' = 'plain';
  if (live && e.linkMode === 'tracked' && !to && e.url) {
    url = e.url;
    mode = 'tracked';
  } else if (live && e.linkMode === 'param' && e.refParam) {
    const base = to ?? e.url ?? website;
    if (!base) return { kind: 'error', status: 404, message: 'No website on file for this firm.' };
    const u = new URL(base);
    u.searchParams.set(e.refParam.name, e.refParam.value);
    url = u.toString();
    mode = 'param';
  } else {
    const base = to ?? website;
    if (!base) return { kind: 'error', status: 404, message: 'No website on file for this firm.' };
    url = base;
  }
  const code = codeToCopy(e, opts.placement ?? null, opts.nowMs);
  if (code && !opts.codeCopied) return { kind: 'copy', url, code, deep: !!to };
  return { kind: 'redirect', url, mode, deep: !!to };
}

// ------------------------------------------------------------------ firm links in off-site text

export interface FirmDomains {
  slug: string;
  domains: readonly string[];
}

/** The firm whose own domains host this URL, or null (explorers, shared help hosts, our own site). */
export function firmForUrl(url: string, firms: readonly FirmDomains[]): string | null {
  for (const f of firms) if (f.domains.length && onFirmDomain(url, f.domains)) return f.slug;
  return null;
}

/** A firm URL as our /go link (exact deep link kept via `to`); any other URL unchanged. */
export function firmOutUrl(url: string, firms: readonly FirmDomains[], siteUrl: string, src: string): string {
  const slug = firmForUrl(url, firms);
  return slug ? goUrl(siteUrl, slug, src, url) : url;
}

/** Rewrites every firm URL in a text (markdown links and bare URLs) to /go with `src`. Other URLs stay as they are. */
export function rewriteFirmUrls(text: string, firms: readonly FirmDomains[], siteUrl: string, src: string): string {
  if (!text || !firms.length) return text;
  return text.replace(/https?:\/\/[^\s)<>\]"'`]+/g, (m) => {
    const trail = /[.,;:!?]+$/.exec(m)?.[0] ?? '';
    const url = trail ? m.slice(0, -trail.length) : m;
    return firmOutUrl(url, firms, siteUrl, src) + trail;
  });
}

// ------------------------------------------------------------------ promo sync

/** The fields of a data/deals.json row the promo-sync check reads. */
export interface PromoDeal {
  id: string;
  firm: string;
  firstSeen?: string | null;
  endedOn?: string | null;
  start?: string | null;
}

export interface PromoSyncIssue {
  slug: string;
  checkedAt: string | null;
  changedOn: string;
  deals: string[];
}

/**
 * Firms whose public deals changed (a deal appeared, started or ended) after our entry was last checked at checkout,
 * while that check is older than `staleDays`. A person then re-checks the code and sets checkedAt; nothing is
 * changed automatically, and no discount figure is ever published from this.
 */
export function promoSyncIssues(entries: readonly AffiliateEntry[], deals: readonly PromoDeal[], nowMs: number, staleDays: number = CHECK_STALE_DAYS): PromoSyncIssue[] {
  const out: PromoSyncIssue[] = [];
  for (const e of entries) {
    if (!isLiveEntry(e, nowMs)) continue;
    const age = checkedAgeDays(e, nowMs);
    if (age !== null && age <= staleDays) continue;
    const checked = e.checkedAt ? Date.parse(e.checkedAt) : Number.NEGATIVE_INFINITY;
    let changed = '';
    const ids: string[] = [];
    for (const d of deals) {
      if (d.firm !== e.slug) continue;
      const dates = [d.firstSeen, d.endedOn, d.start].filter((x): x is string => typeof x === 'string' && Number.isFinite(Date.parse(x)) && Date.parse(x) > checked && Date.parse(x) <= nowMs);
      if (!dates.length) continue;
      ids.push(d.id);
      for (const x of dates) if (x > changed) changed = x;
    }
    if (ids.length) out.push({ slug: e.slug, checkedAt: e.checkedAt, changedOn: changed.slice(0, 10), deals: ids });
  }
  return out;
}
