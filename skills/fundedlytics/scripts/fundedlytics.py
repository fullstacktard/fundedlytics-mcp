#!/usr/bin/env python3
"""Fundedlytics REST client. Dependency-free, Python 3.8+.

Usage: python3 fundedlytics.py <command> [args] [--flag value]
Env:   FUNDEDLYTICS_API_URL (default https://fundedlytics.com), FUNDEDLYTICS_API_KEY (Fundedlytics Pro API key, required)
Commands: summary | health | firms | stats <slug> | payouts <slug> [--order recent|largest] [--limit N] [--before ISO]
          daily <slug> [--days N] | latest [--limit N]
          since [--cursor N] [--limit N] | wallet <address> [--limit N] | rules [slug]
          changes [--firm slug] [--since ISO] [--limit N] | compare <slugA> <slugB>
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("FUNDEDLYTICS_API_URL", "https://fundedlytics.com").rstrip("/")
KEY = os.environ.get("FUNDEDLYTICS_API_KEY", "")


def get(path, **query):
    q = {k: v for k, v in query.items() if v not in (None, "")}
    url = BASE + path + ("?" + urllib.parse.urlencode(q) if q else "")
    headers = {"Accept": "application/json", "User-Agent": "fundedlytics-skill/0.1"}
    if KEY:
        headers["X-API-Key"] = KEY
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        retry = e.headers.get("Retry-After")
        body = e.read().decode("utf-8", "replace")[:300]
        raise RuntimeError(f"HTTP {e.code} for {url}{f' (retry after {retry}s)' if retry else ''}: {body}") from None


def parse(argv):
    pos, flags, i = [], {}, 0
    while i < len(argv):
        a = argv[i]
        if a.startswith("--"):
            nxt = argv[i + 1] if i + 1 < len(argv) else None
            if nxt is None or nxt.startswith("--"):
                flags[a[2:]] = "true"
            else:
                flags[a[2:]] = nxt
                i += 1
        else:
            pos.append(a)
        i += 1
    return pos, flags


def need(pos, n, what):
    if len(pos) <= n:
        sys.exit(f"missing {what}\n{__doc__}")
    return urllib.parse.quote(pos[n], safe="")


def run(cmd, pos, f):
    if cmd == "summary":
        return get("/api/summary")
    if cmd == "health":
        return get("/api/healthz")
    if cmd == "firms":
        return get("/api/firms")
    if cmd == "stats":
        return get(f"/api/firms/{need(pos, 0, 'firm slug')}")
    if cmd == "payouts":
        return get(f"/api/firms/{need(pos, 0, 'firm slug')}/payouts", order=f.get("order"), limit=f.get("limit"), before=f.get("before"))
    if cmd == "daily":
        return get(f"/api/firms/{need(pos, 0, 'firm slug')}/daily", days=f.get("days"))
    if cmd == "latest":
        return get("/api/payouts/latest", limit=f.get("limit"))
    if cmd == "since":
        return get("/api/payouts/since", cursor=f.get("cursor", 0), limit=f.get("limit"))
    if cmd == "wallet":
        return get(f"/api/wallets/{need(pos, 0, 'wallet address')}/payouts", limit=f.get("limit"))
    if cmd == "rules":
        return get(f"/api/rules/{need(pos, 0, 'slug')}") if pos else get("/api/rules")
    if cmd == "changes":
        return get("/api/rule-changes", firm=f.get("firm"), since=f.get("since"), limit=f.get("limit"))
    if cmd == "compare":
        rows = []
        for n in (0, 1):
            s = need(pos, n, "two firm slugs")
            row = {"slug": pos[n], "stats": None, "rules": None}
            for k, path in (("stats", f"/api/firms/{s}"), ("rules", f"/api/rules/{s}")):
                try:
                    row[k] = get(path)
                except RuntimeError:
                    pass
            rows.append(row)
        return {"firms": rows, "source": f"https://fundedlytics.com/compare?a={pos[0]}&b={pos[1]}"}
    print(__doc__, file=sys.stderr)
    sys.exit(2 if cmd else 0)


def main():
    pos, flags = parse(sys.argv[1:])
    cmd = pos.pop(0) if pos else None
    try:
        out = run(cmd, pos, flags)
    except (RuntimeError, urllib.error.URLError, TimeoutError) as e:
        print(str(e), file=sys.stderr)
        sys.exit(1)
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
