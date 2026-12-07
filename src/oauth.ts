// OAuth 2.1 resource-server side of the hosted MCP server (ChatGPT and Claude connectors).
//
// The authorization server lives in hub/ (hub/src/auth/mcpOauth.ts): registration, sign-in and consent, tokens.
// This side only publishes RFC 9728 protected resource metadata and the WWW-Authenticate challenges that point to it.
// Access tokens (fl_oat_...) need no special handling here: like an API key they go to the API's GET /api/key, which
// asks the hub, which resolves the token to the key its grant uses (same plan, limits and usage feed).

export const OAUTH_ACCESS_PREFIX = 'fl_oat_';
export const OAUTH_SCOPE = 'read';

export interface OAuthResourceConfig {
  /** Public origin, e.g. https://fundedlytics.com (MCP_PUBLIC_URL). */
  publicUrl: string;
  /** Authorization server issuer (MCP_OAUTH_ISSUER); default the public origin. Must equal the hub's issuer. */
  issuer?: string | undefined;
  /** Domain verification token for the ChatGPT plugin portal (OPENAI_APPS_CHALLENGE), served as plain text. */
  appsChallenge?: string | undefined;
}

const trim = (s: string) => s.replace(/\/+$/, '');

export function oauthResourceFromEnv(env: NodeJS.ProcessEnv = process.env): OAuthResourceConfig {
  return {
    publicUrl: env.MCP_PUBLIC_URL?.trim() || 'https://fundedlytics.com',
    issuer: env.MCP_OAUTH_ISSUER?.trim() || undefined,
    appsChallenge: env.OPENAI_APPS_CHALLENGE?.trim() || undefined,
  };
}

export const resourceUrl = (c: OAuthResourceConfig): string => `${trim(new URL(c.publicUrl).origin)}/mcp`;
export const issuerUrl = (c: OAuthResourceConfig): string => trim(c.issuer ?? new URL(c.publicUrl).origin);
/** RFC 9728 section 3.1: the well-known path inserted before the resource's path. */
export const resourceMetadataUrl = (c: OAuthResourceConfig): string => `${new URL(c.publicUrl).origin}/.well-known/oauth-protected-resource/mcp`;

/** Paths that serve the protected resource metadata (path-inserted, root, and appended for clients that append). */
export const RESOURCE_METADATA_PATHS: ReadonlySet<string> = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/mcp/.well-known/oauth-protected-resource',
]);

export const APPS_CHALLENGE_PATH = '/.well-known/openai-apps-challenge';

export function protectedResourceMetadata(c: OAuthResourceConfig): Record<string, unknown> {
  const site = new URL(c.publicUrl).origin;
  return {
    resource: resourceUrl(c),
    authorization_servers: [issuerUrl(c)],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Fundedlytics',
    resource_documentation: `${site}/developers`,
    resource_policy_uri: `${site}/privacy`,
    resource_tos_uri: `${site}/terms`,
  };
}

const quote = (s: string) => s.replace(/["\\]/g, '');

/** WWW-Authenticate value for a missing or bad token (RFC 6750 + RFC 9728 resource_metadata). */
export function bearerChallenge(c: OAuthResourceConfig, error?: 'invalid_token' | 'insufficient_scope', description?: string): string {
  const parts = [`resource_metadata="${resourceMetadataUrl(c)}"`, `scope="${OAUTH_SCOPE}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${quote(description)}"`);
  return `Bearer ${parts.join(', ')}`;
}
