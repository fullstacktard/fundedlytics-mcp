#!/usr/bin/env node
// Stream the Fundedlytics live feed (wss://fundedlytics.com/ws) with automatic reconnect + resume.
// Dependency-free: uses the WebSocket global (Node 22+).
// Prints one JSON FeedEvent per line (NDJSON) on stdout; status on stderr.
//
// node stream.mjs [--channels payouts,big_payouts,rule_changes,firm_status] [--firms tradeify,phidias]
//                 [--min-amount 1000] [--state .fundedlytics-cursor] [--max-events N]
// Env: FUNDEDLYTICS_WS_URL (default wss://fundedlytics.com/ws), FUNDEDLYTICS_API_KEY (Fundedlytics Pro API key, required)
import { readFileSync, writeFileSync } from 'node:fs';

if (typeof WebSocket === 'undefined') { console.error('Needs Node 22+ (global WebSocket).'); process.exit(1); }

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) { args[a.slice(2)] = process.argv[i + 1]; i++; }
}
const channels = (args.channels || 'payouts,big_payouts,rule_changes,firm_status').split(',').filter(Boolean);
const firms = args.firms ? args.firms.split(',').filter(Boolean) : undefined;
const minAmount = args['min-amount'] !== undefined ? Number(args['min-amount']) : undefined;
const stateFile = args.state || '.fundedlytics-cursor';
const maxEvents = args['max-events'] ? Number(args['max-events']) : Infinity;
const wsBase = process.env.FUNDEDLYTICS_WS_URL || 'wss://fundedlytics.com/ws';
const key = process.env.FUNDEDLYTICS_API_KEY || '';

let since;
try { since = readFileSync(stateFile, 'utf8').trim() || undefined; } catch { /* first run */ }
const seen = new Set();
let received = 0;
let backoff = 500;
let stopping = false;

function connect() {
  const url = new URL(wsBase);
  if (key) url.searchParams.set('key', key); // browsers/Node WebSocket cannot set X-API-Key; the server accepts ?key=
  const ws = new WebSocket(url);
  let pinger;

  ws.onopen = () => {
    const sub = { type: 'subscribe', channels };
    if (firms) sub.firms = firms;
    if (minAmount !== undefined) sub.minAmount = minAmount;
    if (since) sub.since = since;
    ws.send(JSON.stringify(sub));
    console.error(`[fundedlytics] connected ${url.origin}${url.pathname}${since ? `, resuming after ${since}` : ''}`);
    pinger = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"type":"ping"}'), 25_000);
  };

  ws.onmessage = (m) => {
    let msg;
    try { msg = JSON.parse(String(m.data)); } catch { return; }
    if (msg.type === 'hello') { backoff = 500; return; }
    if (msg.type === 'error') { console.error(`[fundedlytics] server error ${msg.code}: ${msg.message}`); return; }
    if (msg.type !== 'event') return;
    const ev = msg.event;
    if (seen.has(ev.id)) return; // dedupe across reconnects
    seen.add(ev.id);
    if (seen.size > 10_000) seen.delete(seen.values().next().value);
    process.stdout.write(JSON.stringify(ev) + '\n');
    since = ev.id;
    writeFileSync(stateFile, since);
    if (++received >= maxEvents) { stopping = true; ws.close(1000); }
  };

  ws.onclose = (e) => {
    clearInterval(pinger);
    if (stopping) { process.exit(0); }
    console.error(`[fundedlytics] closed (${e.code}); reconnecting in ${backoff} ms`);
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 30_000);
  };
  ws.onerror = () => { /* onclose follows */ };
}

process.on('SIGINT', () => { stopping = true; process.exit(0); });
connect();
