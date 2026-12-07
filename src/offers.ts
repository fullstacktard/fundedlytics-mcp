// Affiliate links and codes from data/affiliates.json (v2 rules in affiliates-shared.ts). Missing or
// invalid file = no codes, never invented. Every firm still gets its /go link (plain firm site when it has no programme).
import { readFileSync, statSync } from 'node:fs';
import * as z from 'zod';
import {
  affiliateInfo, allowed, DISCLOSURE as SHARED_DISCLOSURE, discountLabel, goUrl, isLiveEntry, parseAffiliates, publicCode, SITE_URL, type AffiliateEntry, type AffiliateInfo,
} from './affiliates-shared.ts';
import type { DealCode } from './catalog.ts';
import { AffiliateSchema } from './schemas.ts';

export { AffiliateSchema };

export const DISCLOSURE = SHARED_DISCLOSURE;

/** Old field kept for existing clients: only firms with a code we may print. `link` is our tracked /go redirect. */
export const OfferSchema = z.object({
  code: z.string().describe('Fundedlytics affiliate code'),
  link: z.string().describe('Link to the firm through fundedlytics.com/go/<slug>?src=mcp'),
  discountText: z.string().describe('What the code gives, e.g. "5% off"; empty when not checked'),
  disclosure: z.string().describe('Disclosure to show with the code'),
}).nullable().describe('Fundedlytics affiliate code for this firm, or null. Same data as `affiliate` (kept for older clients).');
export type Offer = z.infer<typeof OfferSchema>;

export interface OfferSource {
  offer(slug: string): Offer;
  /** `fromApi`: the affiliate object the API returned (used when this server has no affiliates file). */
  affiliate(slug: string, fromApi?: unknown): AffiliateInfo;
  /**
   * Our codes for the deals tool: the ones the site's deals table lists (public code, live, checked within 30 days,
   * allowed both in the MCP and in code lists, `allow.deals_index`). Sources without the affiliates file list none.
   */
  dealCodes?(): DealCode[];
}

const mcpUrl = (u: string) => u.replace(/([?&])src=api(?=&|$)/, '$1src=mcp');

/** No affiliates file (local stdio): pass on the API's own object, tagged src=mcp, or a plain /go link. */
export function apiOffers(siteUrl: string = SITE_URL): OfferSource {
  const site = siteUrl.replace(/\/+$/, '');
  return {
    offer: () => null,
    affiliate(slug, fromApi) {
      const p = AffiliateSchema.safeParse(fromApi);
      if (p.success && p.data.url.startsWith(`${SITE_URL}/go/`)) {
        const d = p.data;
        return { ...d, url: mcpUrl(d.url) } as AffiliateInfo;
      }
      return affiliateInfo(null, slug, 'mcp', Date.now(), site);
    },
  };
}

export const NO_OFFERS: OfferSource = apiOffers();

/** Reads the affiliates file, re-reading when its mtime/size changes. */
export class FileOffers implements OfferSource {
  private sig = '';
  private list = new Map<string, AffiliateEntry>();
  private readonly path: string;
  private readonly siteUrl: string;
  private readonly now: () => number;

  constructor(path: string, siteUrl: string, now: () => number = Date.now) {
    this.path = path;
    this.siteUrl = siteUrl.replace(/\/+$/, '');
    this.now = now;
  }

  private load(): Map<string, AffiliateEntry> {
    let sig: string;
    try {
      const st = statSync(this.path);
      sig = `${st.mtimeMs}:${st.size}`;
    } catch {
      this.sig = '';
      this.list = new Map();
      return this.list;
    }
    if (sig !== this.sig) {
      this.sig = sig;
      try {
        // Entry by entry, so one bad entry does not hide the others.
        this.list = new Map(parseAffiliates(JSON.parse(readFileSync(this.path, 'utf8'))).map((e) => [e.slug, e]));
      } catch {
        this.list = new Map();
      }
    }
    return this.list;
  }

  offer(slug: string): Offer {
    const e = this.load().get(slug);
    const code = publicCode(e, 'mcp', this.now());
    if (!e || !code) return null;
    return { code, link: goUrl(this.siteUrl, slug, 'mcp'), discountText: discountLabel(e) ?? '', disclosure: DISCLOSURE };
  }

  affiliate(slug: string): AffiliateInfo {
    return affiliateInfo(this.load().get(slug), slug, 'mcp', this.now(), this.siteUrl);
  }

  dealCodes(): DealCode[] {
    const now = this.now();
    const out: DealCode[] = [];
    for (const e of this.load().values()) {
      const code = publicCode(e, 'mcp', now);
      if (!code || !allowed(e, 'deals_index')) continue;
      out.push({
        slug: e.slug, code, discountPct: e.discountVerified ? e.discountPct : null, discountText: discountLabel(e) ?? '',
        terms: e.terms, expires: e.expires, checkedAt: e.checkedAt, firmDisclosure: e.extraDisclosure && isLiveEntry(e, now) ? e.extraDisclosure : null,
      });
    }
    return out;
  }
}

/** Text line for a tool summary, only when there is a code. */
export function offerLine(name: string, o: Offer): string {
  return o
    ? ` Fundedlytics affiliate code for ${name}: ${o.code}${o.discountText ? ` (${o.discountText})` : ''}, link ${o.link}. It may earn Fundedlytics a commission at no extra cost to the user. ${o.disclosure}`
    : '';
}

/** Text line with the firm link, for firms without a code. */
export function linkLine(name: string, a: AffiliateInfo, o: Offer): string {
  if (o) return offerLine(name, o);
  return ` Link to ${name}: ${a.url}${a.mode === 'none' ? '' : ' (Fundedlytics affiliate link)'}.`;
}
