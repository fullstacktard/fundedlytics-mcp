// Public page URLs on fundedlytics.com that every tool result cites.
import type { SourceLink } from './schemas.ts';

export const DEFAULT_SITE_URL = 'https://fundedlytics.com';

export class Links {
  readonly site: string;
  readonly api: string;

  constructor(siteUrl: string = DEFAULT_SITE_URL, apiUrl: string = siteUrl) {
    this.site = siteUrl.replace(/\/+$/, '');
    this.api = apiUrl.replace(/\/+$/, '');
  }

  private page(path: string, query: Record<string, string | number | undefined> = {}): string {
    const u = new URL(this.site + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
    return u.toString();
  }

  home(): SourceLink { return { label: 'Fundedlytics: all firms', url: this.page('/') }; }
  firm(slug: string, name?: string): SourceLink { return { label: `${name ?? slug} payouts`, url: this.page(`/firms/${encodeURIComponent(slug)}`) }; }
  rules(slug?: string, name?: string): SourceLink {
    return slug
      ? { label: `${name ?? slug} rules`, url: this.page(`/rules/${encodeURIComponent(slug)}`) }
      : { label: 'Rules comparison', url: this.page('/rules') };
  }
  ruleChanges(firm?: string): SourceLink { return { label: firm ? `${firm} rule changes` : 'Rule-change log', url: this.page('/rule-changes', { firm }) }; }
  ruleChangesRss(): SourceLink { return { label: 'Rule-change RSS', url: this.page('/rule-changes/rss.xml') }; }
  wallet(addr: string): SourceLink { return { label: 'Wallet payouts', url: this.page(`/wallet/${encodeURIComponent(addr)}`) }; }
  compare(a: string, b: string): SourceLink { return { label: `Compare ${a} vs ${b}`, url: this.page('/compare', { a, b }) }; }
  accounts(): SourceLink { return { label: 'Accounts compared', url: this.page('/accounts') }; }
  deals(firm?: string): SourceLink { return firm ? { label: `${firm} deals`, url: this.page(`/firms/${encodeURIComponent(firm)}/deals`) } : { label: 'Deals and discount codes', url: this.page('/deals') }; }
  launches(): SourceLink { return { label: 'New accounts and launches', url: this.page('/new-accounts') }; }
  health(slug: string, name?: string): SourceLink { return { label: `${name ?? slug} health`, url: this.page(`/firms/${encodeURIComponent(slug)}/health`) }; }
  sitePage(path: string, label: string): SourceLink { return { label, url: this.page(path) }; }
  disclosure(): SourceLink { return { label: 'How we make money', url: this.page('/about') + '#money' }; }
  methodology(): SourceLink { return { label: 'Methodology', url: this.page('/methodology') }; }
  developers(section = ''): SourceLink { return { label: `Developer docs${section ? `: ${section}` : ''}`, url: this.page(`/developers${section ? `/${section}` : ''}`) }; }
  apiEndpoint(path: string, label = 'API'): SourceLink { return { label: `${label} (JSON)`, url: this.api + path }; }
  wsUrl(): string { return this.site.replace(/^http/, 'ws') + '/ws'; }
}
