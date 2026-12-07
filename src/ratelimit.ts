// Fixed-window in-memory rate limiter (per client IP, or per API key when one is sent).
export interface RateLimitResult { allowed: boolean; limit: number; remaining: number; resetSeconds: number }

export class RateLimiter {
  private readonly hits = new Map<string, { windowStart: number; count: number }>();
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(windowMs = 60_000, now: () => number = Date.now) {
    this.windowMs = windowMs;
    this.now = now;
  }

  check(key: string, limit: number): RateLimitResult {
    const t = this.now();
    let e = this.hits.get(key);
    if (!e || t - e.windowStart >= this.windowMs) {
      e = { windowStart: t, count: 0 };
      this.hits.set(key, e);
      if (this.hits.size > 50_000) this.sweep(t);
    }
    const resetSeconds = Math.max(1, Math.ceil((e.windowStart + this.windowMs - t) / 1000));
    if (e.count >= limit) return { allowed: false, limit, remaining: 0, resetSeconds };
    e.count++;
    return { allowed: true, limit, remaining: limit - e.count, resetSeconds };
  }

  private sweep(t: number): void {
    for (const [k, v] of this.hits) if (t - v.windowStart >= this.windowMs) this.hits.delete(k);
  }
}
