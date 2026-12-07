// Runs the dependency-free skill scripts (skills/fundedlytics/scripts) against the fake API + websocket.
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startFakeApi, type FakeApi } from './fake-api.ts';
import * as fx from './fixtures.ts';

const run = promisify(execFile);
const dir = fileURLToPath(new URL('../skills/fundedlytics/scripts/', import.meta.url));
const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null;

let api: FakeApi;
let tmp: string;
beforeAll(async () => { api = await startFakeApi(); tmp = mkdtempSync(join(tmpdir(), 'fl-skill-')); });
afterAll(async () => { await api.close(); rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { api.requests.length = 0; api.wsClientMessages.length = 0; api.wsConnections = 0; api.wsDropAfter = 0; });

const env = () => ({ ...process.env, FUNDEDLYTICS_API_URL: api.url, FUNDEDLYTICS_WS_URL: api.wsUrl, FUNDEDLYTICS_API_KEY: 'skill-key' });
const clients: Array<[string, string[]]> = [['node', [process.execPath, join(dir, 'fundedlytics.mjs')]]];
if (python) clients.push(['python', [python, join(dir, 'fundedlytics.py')]]);
const streams: Array<[string, string[]]> = [['node', [process.execPath, join(dir, 'stream.mjs')]]];
if (python) streams.push(['python', [python, join(dir, 'stream.py')]]);

describe.each(clients)('REST client (%s)', (_name, [bin, script]) => {
  const cli = async (...args: string[]) => JSON.parse((await run(bin!, [script!, ...args], { env: env() })).stdout);

  it('stats / firms / payouts / wallet / rules / changes / compare / since', async () => {
    expect((await cli('stats', 'tradeify')).paid30d).toBe(480_200.25);
    expect(api.requests.at(-1)).toMatchObject({ path: '/api/firms/tradeify', apiKey: 'skill-key' });
    expect(await cli('firms')).toHaveLength(3);
    expect((await cli('payouts', 'tradeify', '--order', 'largest', '--limit', '1'))[0].amount).toBe(18_000);
    expect(api.requests.at(-1)!.query).toEqual({ order: 'largest', limit: '1' });
    expect(await cli('wallet', fx.WALLET_A)).toHaveLength(3);
    expect((await cli('rules', 'phidias')).plans[0].plan).toBe('50K Static');
    expect(await cli('changes', '--firm', 'tradeify', '--since', '2026-11-01')).toHaveLength(1);
    const cmp = await cli('compare', 'tradeify', 'offchainfx');
    expect(cmp.firms[1]).toMatchObject({ slug: 'offchainfx', rules: null });
    expect((await cli('since', '--cursor', '103')).items.map((p: { id: number }) => p.id)).toEqual([104, 105]);
  });

  it('exits non-zero with the HTTP status on errors', async () => {
    const err = await run(bin!, [script!, 'stats', 'nosuchfirm'], { env: env() }).catch((e: { code: number; stderr: string }) => e);
    expect(err).toMatchObject({ code: 1 });
    expect((err as { stderr: string }).stderr).toMatch(/HTTP 404/);
  });
});

describe.each(streams)('websocket stream with resume (%s)', (name, [bin, script]) => {
  it('reconnects after drops and resumes from the last event id without duplicates', async () => {
    api.wsDropAfter = 2; // server closes each connection after 2 events
    const state = join(tmp, `cursor-${name}`);
    const { stdout } = await run(bin!, [script!, '--state', state, '--max-events', '5'], { env: env(), timeout: 15_000 });
    const ids = stdout.trim().split('\n').map((l) => JSON.parse(l).id);
    expect(ids).toEqual(['101', '102', '103', '104', '105']);
    expect(readFileSync(state, 'utf8')).toBe('105');
    expect(api.wsConnections).toBe(3);
    const subs = api.wsClientMessages.filter((m) => (m as { type: string }).type === 'subscribe') as Array<{ since?: string; channels: string[] }>;
    expect(subs.map((s) => s.since)).toEqual([undefined, '102', '104']);
    expect(subs[0]!.channels).toContain('payouts');

    // A fresh run with the saved cursor resumes after 105 -> nothing new; filter test with a new cursor file instead.
    api.wsDropAfter = 0;
    const { stdout: big } = await run(bin!, [script!, '--state', join(tmp, `big-${name}`), '--min-amount', '5000', '--max-events', '2'], { env: env(), timeout: 15_000 });
    expect(big.trim().split('\n').map((l) => JSON.parse(l).payout.amount)).toEqual([18_000, 9_500]);
    expect(api.wsClientMessages.at(-1)).toMatchObject({ type: 'subscribe', minAmount: 5000 });
  });
});
