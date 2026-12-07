// Firm pages cited in tool results (rule sources, deal and launch pages, websites) go through
// fundedlytics.com/go/<firm>?src=mcp&to=<exact page>. Only URLs on a firm's own domains
// (data/firms/*.json next to the affiliates file) change; explorers, API URLs and our own pages stay as they are.
// Without the data dir (npx stdio installs) results are returned unchanged.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { firmOutUrl, type FirmDomains } from './affiliates-shared.ts';

const KEYS = new Set(['source', 'website']);

export class FirmOutLinks {
  private loadedAt = -Infinity;
  private firms: FirmDomains[] = [];
  private websites = new Map<string, string>();
  private readonly dir: string;
  private readonly siteUrl: string;
  private readonly now: () => number;

  constructor(firmsDir: string, siteUrl: string, now: () => number = Date.now) {
    this.dir = firmsDir;
    this.siteUrl = siteUrl.replace(/\/+$/, '');
    this.now = now;
  }

  /** One instance per firms dir and site (the hosted server builds a server per request; the registry is re-read every 10 minutes). */
  private static shared = new Map<string, FirmOutLinks>();

  static nextTo(affiliatesFile: string, siteUrl: string): FirmOutLinks {
    const dir = join(dirname(affiliatesFile), 'firms');
    const k = `${dir}\n${siteUrl}`;
    let hit = FirmOutLinks.shared.get(k);
    if (!hit) {
      hit = new FirmOutLinks(dir, siteUrl);
      FirmOutLinks.shared.set(k, hit);
    }
    return hit;
  }

  /** The firm's official website from the registry (https only), or null. */
  website(slug: string): string | null {
    this.domains();
    return this.websites.get(slug) ?? null;
  }

  domains(): FirmDomains[] {
    if (this.now() - this.loadedAt < 600_000) return this.firms;
    this.loadedAt = this.now();
    const out: FirmDomains[] = [];
    const websites = new Map<string, string>();
    try {
      for (const f of readdirSync(this.dir)) {
        if (!f.endsWith('.json')) continue;
        try {
          const j = JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as { slug?: unknown; domains?: unknown; website?: unknown };
          if (typeof j.slug === 'string' && Array.isArray(j.domains)) out.push({ slug: j.slug, domains: j.domains.filter((d): d is string => typeof d === 'string' && !!d) });
          if (typeof j.slug === 'string' && typeof j.website === 'string' && /^https:\/\/[^\s]+$/.test(j.website)) websites.set(j.slug, j.website);
        } catch {
          // one bad file never hides the others
        }
      }
    } catch {
      // no registry: nothing to rewrite
    }
    this.firms = out;
    this.websites = websites;
    return out;
  }

  url(u: string): string {
    return firmOutUrl(u, this.domains(), this.siteUrl, 'mcp');
  }

  /** A copy of a tool result with every `source` / `website` URL on a firm's own domains routed through /go. */
  rewrite<T>(data: T): T {
    if (!this.domains().length) return data;
    const walk = (v: unknown, key: string | null): unknown => {
      if (typeof v === 'string') return key && KEYS.has(key) && /^https?:\/\//.test(v) ? this.url(v) : v;
      if (Array.isArray(v)) return v.map((x) => walk(x, null));
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, k)]));
      return v;
    };
    return walk(data, null) as T;
  }
}
