#!/usr/bin/env node
// stdio entry point: `npx -y fundedlytics-mcp` (configure via FUNDEDLYTICS_API_URL / FUNDEDLYTICS_API_KEY).
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configFromEnv, createServer } from './server.ts';
import { VERSION } from './version.ts';

const arg = process.argv[2];
if (arg === '--version' || arg === '-v') {
  console.error(VERSION);
  process.exit(0);
}
if (arg === '--help' || arg === '-h') {
  console.error(`fundedlytics-mcp ${VERSION}: MCP server (stdio) for prop-firm payouts verified on-chain.

Env:
  FUNDEDLYTICS_API_URL   API host (default https://fundedlytics.com)
  FUNDEDLYTICS_API_KEY   Fundedlytics API key (required; free with a free account at https://fundedlytics.com/account#keys, Pro for every tool)
  FUNDEDLYTICS_SITE_URL  site used for source links (default https://fundedlytics.com)
  FUNDEDLYTICS_AFFILIATES_FILE  optional affiliates.json with referral codes (hosted server)

Docs: https://fundedlytics.com/developers/mcp`);
  process.exit(0);
}

const server = createServer(configFromEnv());
await server.connect(new StdioServerTransport());
console.error(`fundedlytics-mcp ${VERSION} running on stdio`);
