// Builds a configured McpServer (shared by the hosted HTTP and stdio entry points).
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FundedlyticsClient, type ResponseCache } from './client.ts';
import { methodologyMarkdown, SERVER_DESCRIPTION } from './content.ts';
import { directoryOffers, stripData } from './directory.ts';
import { DEFAULT_SITE_URL, Links } from './links.ts';
import { apiOffers, FileOffers, type OfferSource } from './offers.ts';
import { registerTools } from './tools.ts';
import { VERSION } from './version.ts';
import { FirmOutLinks } from './links-out.ts';
import { SiteData } from './site.ts';

export interface ServerConfig {
  apiUrl?: string;
  siteUrl?: string;
  /** Where this process reads the site's own JSON (/accounts/data, /best-prop-firms/data); default siteUrl. */
  appUrl?: string;
  /** Where this process reads the hub's public routes (/hub/trustpilot, /hub/execution); default siteUrl. */
  hubUrl?: string;
  apiKey?: string | undefined;
  cache?: ResponseCache | undefined;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** data/affiliates.json path (hosted server); unset = the affiliate object the API returns, tagged src=mcp. */
  affiliatesFile?: string | undefined;
  /** Test override for the offer source. */
  offers?: OfferSource;
  /**
   * Directory-safe output (OAuth connections and keyless discovery): no affiliate codes, links or commission wording,
   * official firm URLs, how_to_subscribe not listed. API-key clients (default) keep the full output.
   */
  directory?: boolean;
}

const BASE_INSTRUCTIONS =
  'Fundedlytics: prop-firm payouts verified on-chain, firm rules and prices, and a dated rule-change log. Cite the `sources` URLs from each result. ' +
  'Which tool to use: list_firms is the full directory of tracked firms and gives the slugs the other tools take; firm_profile is the one-call ' +
  'overview of one firm; firm_stats is payout statistics only; rank_firms gives ranked lists (Fundedlytics score, cheapest, instant funding, ' +
  'static drawdown) with the basis of each; compare_firms puts 2 to 4 firms side by side; find_accounts lists every account with price and rules; ' +
  'rules has every plan of one firm; rule_changes is the dated change log; firm_health says whether a firm shows warning signs; deals lists the ' +
  'deals firms publish; launches lists new plans. Also: payout_speed (published first-payout waits), top_traders (wallet addresses only), ' +
  'firm_reviews (Trustpilot), execution_costs, market_stats, glossary, reports, and the calculators check_rules, payout_calendar and cost_to_funded. ' +
  'Numbers are on-chain payouts only (off-chain payouts are not visible, so totals are a lower bound); firms with verifiable=false have no numbers. ' +
  'Price, plan and deal rows carry `verified`: say when a value is unverified, and never quote a held value (its figures are null; point to the firm\'s site). ' +
  'Do not give financial advice or speculate about who owns a wallet.';

/** Server instructions. API-key connections also get the note on the `affiliate` field their results carry. */
export function instructions(directory = false): string {
  return directory
    ? BASE_INSTRUCTIONS
    : `${BASE_INSTRUCTIONS} Firm results on API-key connections also carry an \`affiliate\` object (the firm link, and a Fundedlytics affiliate code where ` +
      'there is one) with a disclosure; when you pass on a code or affiliate link, show its disclosure. Codes and links never affect rankings, scores or verdicts.';
}

export const INSTRUCTIONS = instructions(false);

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const apiUrl = env.FUNDEDLYTICS_API_URL?.trim() || DEFAULT_SITE_URL;
  return {
    apiUrl,
    siteUrl: env.FUNDEDLYTICS_SITE_URL?.trim() || DEFAULT_SITE_URL,
    ...(env.FUNDEDLYTICS_APP_URL?.trim() ? { appUrl: env.FUNDEDLYTICS_APP_URL.trim() } : {}),
    ...(env.HUB_URL?.trim() ? { hubUrl: env.HUB_URL.trim() } : {}),
    apiKey: env.FUNDEDLYTICS_API_KEY?.trim() || undefined,
    affiliatesFile: env.FUNDEDLYTICS_AFFILIATES_FILE?.trim() || undefined,
    ...(env.FUNDEDLYTICS_TIMEOUT_MS ? { timeoutMs: Number(env.FUNDEDLYTICS_TIMEOUT_MS) } : {}),
  };
}

export function createServer(cfg: ServerConfig = {}): McpServer {
  const apiUrl = cfg.apiUrl ?? DEFAULT_SITE_URL;
  // Source links are public URLs: the API is served under the site (/api/*), even when this process
  // reaches it on an internal address (FUNDEDLYTICS_API_URL).
  const siteUrl = cfg.siteUrl ?? DEFAULT_SITE_URL;
  const links = new Links(siteUrl, siteUrl);
  const client = new FundedlyticsClient({
    baseUrl: apiUrl, apiKey: cfg.apiKey, cache: cfg.cache,
    ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
    ...(cfg.timeoutMs ? { timeoutMs: cfg.timeoutMs } : {}),
  });

  const server = new McpServer(
    { name: 'fundedlytics', title: 'Fundedlytics', version: VERSION, websiteUrl: links.site, description: SERVER_DESCRIPTION },
    { instructions: instructions(cfg.directory), capabilities: { tools: {}, resources: {} } },
  );

  const directory = cfg.directory === true;
  const registry = cfg.affiliatesFile ? FirmOutLinks.nextTo(cfg.affiliatesFile, links.site) : undefined;
  const offers = directory
    ? directoryOffers((slug) => registry?.website(slug) ?? null, links.site)
    : cfg.offers ?? (cfg.affiliatesFile ? new FileOffers(cfg.affiliatesFile, links.site) : apiOffers(links.site));
  // Directory mode keeps firm URLs as they are (no /go redirect).
  const firmLinks = directory ? undefined : registry;
  const site = new SiteData({
    appUrl: cfg.appUrl ?? siteUrl, siteUrl, hubUrl: cfg.hubUrl, cache: cfg.cache,
    ...(cfg.fetch ? { fetch: cfg.fetch } : {}), ...(cfg.timeoutMs ? { timeoutMs: cfg.timeoutMs } : {}),
  });
  registerTools(server, { client, links, site, offers, directory, ...(firmLinks ? { firmLinks } : {}) });
  const view = <T>(data: T): T => (directory ? stripData(data) : data);

  server.registerResource('firms', 'fundedlytics://firms', {
    title: 'Tracked prop firms',
    description: 'All firms with slug, category, rail and on-chain payout stats (JSON, same as GET /api/firms).',
    mimeType: 'application/json',
  }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(view(await client.firms()), null, 2) }],
  }));

  server.registerResource('firm', new ResourceTemplate('fundedlytics://firms/{slug}', { list: undefined }), {
    title: 'One prop firm',
    description: 'Firm detail incl. methodology sources (JSON, same as GET /api/firms/{slug}).',
    mimeType: 'application/json',
  }, async (uri, { slug }) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(view(await client.firm(String(slug))), null, 2) }],
  }));

  server.registerResource('methodology', 'fundedlytics://methodology', {
    title: 'Methodology',
    description: 'What counts as a payout, what is excluded, freshness and caveats.',
    mimeType: 'text/markdown',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: methodologyMarkdown(links) }] }));

  return server;
}
