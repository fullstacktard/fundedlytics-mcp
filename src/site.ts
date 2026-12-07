// JSON the fundedlytics.com site itself serves (app/): the accounts table and the ranked lists. These are public
// routes (no API key), so no key is ever sent to them. The hosted server reads them from the app container
// (FUNDEDLYTICS_APP_URL) and falls back to the public site when that address does not answer.
import type * as z from 'zod';
import {
  AccountsDataSchema, ExecutionDataSchema, GlossaryDataSchema, ListsDataSchema, ReportsDataSchema, StatsDataSchema, TradersDataSchema, TrustpilotDataSchema,
  type AccountRow, type ExecutionData, type GlossaryData, type ListsData, type ReportsData, type StatsData, type TradersData, type TrustpilotData,
} from './catalog.ts';
import { ApiError, FundedlyticsClient, type ResponseCache } from './client.ts';

export class SiteData {
  private readonly clients: FundedlyticsClient[];
  private readonly hubClients: FundedlyticsClient[];

  constructor(opts: { appUrl: string; siteUrl: string; hubUrl?: string | undefined; cache?: ResponseCache | undefined; fetch?: typeof fetch; timeoutMs?: number }) {
    const make = (list: string[]) => [...new Set(list.map((u) => u.replace(/\/+$/, '')))].map((baseUrl) => new FundedlyticsClient({
      baseUrl, cache: opts.cache, ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    }));
    this.clients = make([opts.appUrl, opts.siteUrl]);
    // The hub's public routes (/hub/trustpilot, /hub/execution/firm/<slug>) are also served under the site.
    this.hubClients = make([opts.hubUrl ?? opts.siteUrl, opts.siteUrl]);
  }

  /** Every account row of /accounts (rules watcher plans plus data/accounts-extra.json), as the page builds them. */
  async accounts(): Promise<AccountRow[]> {
    return (await this.get('/accounts/data', AccountsDataSchema)).rows;
  }

  /** The /best-prop-firms ranking and the cheapest, instant funding, static drawdown and fastest payout lists. */
  lists(): Promise<ListsData> {
    return this.get('/best-prop-firms/data', ListsDataSchema);
  }

  /** The firm page's Traders tab: repeat payees, top 10% share, traders and the largest payouts, per window. */
  traders(slug: string): Promise<TradersData> { return this.get(`/firms/${encodeURIComponent(slug)}/traders/data`, TradersDataSchema); }
  /** /stats: market totals for 30 and 7 days, each firm's 30 day figures, and the split by market. */
  stats(): Promise<StatsData> { return this.get('/stats/data', StatsDataSchema); }
  glossary(): Promise<GlossaryData> { return this.get('/glossary/data', GlossaryDataSchema); }
  reports(): Promise<ReportsData> { return this.get('/reports/data', ReportsDataSchema); }
  /** Trustpilot score and review count per firm, as the firm overview shows them (hub, read only). */
  trustpilot(): Promise<TrustpilotData> { return this.get('/hub/trustpilot', TrustpilotDataSchema, this.hubClients); }
  /** Self-reported fills and trader execution reports for one firm (the firm page's execution module). */
  execution(slug: string): Promise<ExecutionData> { return this.get(`/hub/execution/firm/${encodeURIComponent(slug)}`, ExecutionDataSchema, this.hubClients); }

  private async get<T>(path: string, schema: z.ZodType<T>, clients: FundedlyticsClient[] = this.clients): Promise<T> {
    let last: unknown;
    for (const c of clients) {
      try {
        return await c.get(path, {}, schema);
      } catch (e) {
        last = e;
        // Only a missing or failing address is worth a second try; a 404 or bad data would be the same on the site.
        if (!(e instanceof ApiError) || !['unavailable', 'upstream_error'].includes(e.code)) throw e;
      }
    }
    throw last instanceof ApiError ? last : new ApiError('unavailable', 'fundedlytics.com data is unavailable, retry shortly', { url: path });
  }
}
