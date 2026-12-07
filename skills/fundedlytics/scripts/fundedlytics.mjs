#!/usr/bin/env node
// Fundedlytics REST client. Dependency-free, Node 18+.
// Usage: node fundedlytics.mjs <command> [args] [--flag value]
// Env: FUNDEDLYTICS_API_URL (default https://fundedlytics.com), FUNDEDLYTICS_API_KEY (Fundedlytics Pro API key, required)
const USAGE = `Commands:
  summary                                   headline totals
  firms                                     all firms with payout stats
  stats <slug>                              one firm: stats, methodology sources
  payouts <slug> [--order recent|largest] [--limit N] [--before ISO]
  daily <slug> [--days N]                   daily series (UTC)
  latest [--limit N]                        latest payouts, all firms
  since [--cursor N] [--limit N]            payouts after an id cursor (backfill/sync)
  wallet <address> [--limit N]              all payouts to a wallet
  rules [slug]                              rules for all firms or one
  changes [--firm slug] [--since ISO] [--limit N]
  compare <slugA> <slugB>                   stats + rules side by side
  health                                    API health`;

const base = (process.env.FUNDEDLYTICS_API_URL || 'https://fundedlytics.com').replace(/\/+$/, '');
const key = process.env.FUNDEDLYTICS_API_KEY || '';

function parse(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) flags[a.slice(2)] = 'true'; else { flags[a.slice(2)] = v; i++; } }
    else pos.push(a);
  }
  return { pos, flags };
}

async function get(path, query = {}) {
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  const headers = { accept: 'application/json', 'user-agent': 'fundedlytics-skill/0.1' };
  if (key) headers['x-api-key'] = key;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  if (!res.ok) {
    const retry = res.headers.get('retry-after');
    throw new Error(`HTTP ${res.status} for ${url}${retry ? ` (retry after ${retry}s)` : ''}: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

const enc = encodeURIComponent;
const need = (v, what) => { if (!v) { console.error(`missing ${what}\n\n${USAGE}`); process.exit(2); } return v; };

async function run(cmd, pos, f) {
  switch (cmd) {
    case 'summary': return get('/api/summary');
    case 'health': return get('/api/healthz');
    case 'firms': return get('/api/firms');
    case 'stats': return get(`/api/firms/${enc(need(pos[0], 'firm slug'))}`);
    case 'payouts': return get(`/api/firms/${enc(need(pos[0], 'firm slug'))}/payouts`, { order: f.order, limit: f.limit, before: f.before });
    case 'daily': return get(`/api/firms/${enc(need(pos[0], 'firm slug'))}/daily`, { days: f.days });
    case 'latest': return get('/api/payouts/latest', { limit: f.limit });
    case 'since': return get('/api/payouts/since', { cursor: f.cursor ?? 0, limit: f.limit });
    case 'wallet': return get(`/api/wallets/${enc(need(pos[0], 'wallet address'))}/payouts`, { limit: f.limit });
    case 'rules': return pos[0] ? get(`/api/rules/${enc(pos[0])}`) : get('/api/rules');
    case 'changes': return get('/api/rule-changes', { firm: f.firm, since: f.since, limit: f.limit });
    case 'compare': {
      const slugs = [need(pos[0], 'first slug'), need(pos[1], 'second slug')];
      const rows = await Promise.all(slugs.map(async (s) => {
        const [stats, rules] = await Promise.allSettled([get(`/api/firms/${enc(s)}`), get(`/api/rules/${enc(s)}`)]);
        return { slug: s, stats: stats.status === 'fulfilled' ? stats.value : null, rules: rules.status === 'fulfilled' ? rules.value : null };
      }));
      return { firms: rows, source: `https://fundedlytics.com/compare?a=${enc(slugs[0])}&b=${enc(slugs[1])}` };
    }
    default: console.error(USAGE); process.exit(cmd ? 2 : 0);
  }
}

const { pos, flags } = parse(process.argv.slice(2));
const cmd = pos.shift();
try {
  const out = await run(cmd, pos, flags);
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
}
