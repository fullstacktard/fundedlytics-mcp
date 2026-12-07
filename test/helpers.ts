import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createServer, type ServerConfig } from '../src/server.ts';

export async function inMemoryClient(cfg: ServerConfig): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = createServer(cfg);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(ct);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
  return { result: r, data: r.structuredContent as Record<string, any> | undefined, text: (r.content[0] as { text: string }).text };
}

export function errorOf(text: string): { code: string; message: string; status: number | null; retryAfterSeconds: number | null } {
  return JSON.parse(text).error;
}
