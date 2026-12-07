import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FirmOutLinks } from '../src/links-out.ts';

describe('FirmOutLinks: firm pages in tool results go through /go?src=mcp', () => {
  it('rewrites source and website URLs on the firm\'s domains only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fl-mcp-links-'));
    mkdirSync(join(dir, 'firms'));
    writeFileSync(join(dir, 'firms', 'vest.json'), JSON.stringify({ slug: 'vest', domains: ['vestmarkets.com'] }));
    const l = FirmOutLinks.nextTo(join(dir, 'affiliates.json'), 'https://fundedlytics.com');
    const out = l.rewrite({
      firm: { slug: 'vest', website: 'https://vestmarkets.com', plans: [{ source: 'https://help.vestmarkets.com/p' }] },
      sources: [{ label: 'Vest', url: 'https://fundedlytics.com/firms/vest' }],
      changes: [{ source: 'https://x.com/vest' }],
    });
    expect(out.firm.website).toBe('https://fundedlytics.com/go/vest?src=mcp&to=https%3A%2F%2Fvestmarkets.com');
    expect(out.firm.plans[0]!.source).toBe('https://fundedlytics.com/go/vest?src=mcp&to=https%3A%2F%2Fhelp.vestmarkets.com%2Fp');
    expect(out.sources[0]!.url).toBe('https://fundedlytics.com/firms/vest');
    expect(out.changes[0]!.source).toBe('https://x.com/vest');
  });

  it('returns data unchanged without a registry', () => {
    const l = new FirmOutLinks('/nonexistent', 'https://fundedlytics.com');
    const d = { source: 'https://vestmarkets.com' };
    expect(l.rewrite(d)).toBe(d);
  });
});
