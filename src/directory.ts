// Directory-safe output for OAuth connections (ChatGPT and Claude directories)
// and keyless discovery: no affiliate codes or our-code fields, no /go redirect links (the firm's official URL
// instead), no commission wording. Firm-published deals stay as plain data. API-key clients keep the full output.
import * as z from 'zod';
import type { AffiliateInfo } from './affiliates-shared.ts';
import type { OfferSource } from './offers.ts';

/** Result fields that carry our affiliate links or codes; absent from directory output and its output schemas. */
export const DIRECTORY_DROP: ReadonlySet<string> = new Set(['offer', 'offers', 'affiliate', 'affiliates', 'ours', 'firmDisclosure']);

/** Note on the deals tool in directory mode (every deal there is published by the firm). */
export const DIRECTORY_DEALS_NOTE = 'Every deal here is published by the firm itself and read from the source page shown. Check the firm\'s page before buying.';

const describe = <T extends z.ZodType>(t: T, d: string | undefined): T => (d ? (t.describe(d) as T) : t);

/** A copy of a schema without the DIRECTORY_DROP keys, at any depth (objects, arrays, records, optional, nullable). */
export function stripSchema(t: z.ZodType): z.ZodType {
  if (t instanceof z.ZodObject) return describe(z.object(stripShape(t.shape as z.ZodRawShape)), t.description);
  if (t instanceof z.ZodArray) return describe(z.array(stripSchema(t.element as z.ZodType)), t.description);
  if (t instanceof z.ZodOptional) return describe(stripSchema(t.unwrap() as z.ZodType).optional(), t.description);
  if (t instanceof z.ZodNullable) return describe(stripSchema(t.unwrap() as z.ZodType).nullable(), t.description);
  // deals `source`: only firm-published deals are listed here.
  if (t instanceof z.ZodEnum && (t.options as unknown[]).includes('affiliate')) {
    return describe(z.enum((t.options as string[]).filter((o) => o !== 'affiliate') as [string, ...string[]]), t.description);
  }
  if (t instanceof z.ZodRecord) return describe(z.record(z.string(), stripSchema(t.valueType as z.ZodType)), t.description);
  return t;
}

const shapes = new WeakMap<z.ZodRawShape, z.ZodRawShape>();

/** stripSchema for a raw shape (tool outputSchema); memoised per shape object. */
export function stripShape(shape: z.ZodRawShape): z.ZodRawShape {
  const hit = shapes.get(shape);
  if (hit) return hit;
  const out: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(shape)) if (!DIRECTORY_DROP.has(k)) out[k] = stripSchema(v as z.ZodType);
  shapes.set(shape, out);
  return out;
}

/** Affiliate or commission wording in text that comes from data (firm notes, methodology); same words the e2e check bans. */
export const DIRECTORY_WORDING = /affiliat|earn[^.]*commission|commission at no|our code/i;

/**
 * Text with every sentence that carries DIRECTORY_WORDING dropped (never reworded). Single tokens (URLs, slugs, codes)
 * are left as they are; a text that is one such sentence becomes ''.
 */
export function stripText(s: string): string {
  if (!/\s/.test(s.trim()) || !DIRECTORY_WORDING.test(s)) return s;
  return s.split(/(?<=[.!?;])\s+/).filter((x) => !DIRECTORY_WORDING.test(x)).join(' ');
}

/** A copy of a result without the DIRECTORY_DROP keys, at any depth, and without affiliate wording in its text. */
export function stripData<T>(v: T): T {
  if (typeof v === 'string') return stripText(v) as T;
  if (Array.isArray(v)) return v.map((x) => stripData(x)) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !DIRECTORY_DROP.has(k)).map(([k, x]) => [k, stripData(x)])) as T;
  }
  return v;
}

/**
 * Offer source for directory mode: no codes, no deal codes, and the firm's official website as its link
 * (fundedlytics.com/firms/<slug> when no website is on file). Used for links in summaries, deals and firm_profile.
 */
export function directoryOffers(website: (slug: string) => string | null, siteUrl: string): OfferSource {
  const site = siteUrl.replace(/\/+$/, '');
  return {
    offer: () => null,
    affiliate: (slug): AffiliateInfo => ({ url: website(slug) ?? `${site}/firms/${slug}`, mode: 'none', disclosure: '' }),
    dealCodes: () => [],
  };
}
