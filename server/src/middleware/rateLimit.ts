const DEFAULT_WINDOW_MS = 10_000;
const DEFAULT_MAX_REQUESTS = 5;
const DEFAULT_MAX_KEYS = 10_000;

export interface SlidingWindowRateLimiterOptions {
  windowMs?: number;
  maxRequests?: number;
  maxKeys?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

/**
 * In-memory rolling-window rate limiter.
 * Note: This is single-instance rate limiting; a shared store such as Redis
 * is required when scaling across multiple backend instances.
 */
export class SlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions = {}) {
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxRequests = options.maxRequests ?? DEFAULT_MAX_REQUESTS;
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  }

  consume(key: string, now = Date.now()): RateLimitResult {
    this.pruneExpired(now);

    const existing = this.buckets.get(key) ?? [];
    const cutoff = now - this.windowMs;
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      const oldestTs = recent[0]!;
      const retryAfterMs = Math.max(1, oldestTs + this.windowMs - now);
      this.buckets.set(key, recent);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        remaining: 0,
      };
    }

    recent.push(now);
    // Refresh insertion order for bounded LRU-style eviction if maxKeys is hit.
    this.buckets.delete(key);
    this.buckets.set(key, recent);

    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }

    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, this.maxRequests - recent.length),
    };
  }

  getTrackedKeyCount(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
  }

  private pruneExpired(now: number): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      const valid = timestamps.filter((ts) => ts > cutoff);
      if (valid.length === 0) {
        this.buckets.delete(key);
      } else if (valid.length !== timestamps.length) {
        this.buckets.set(key, valid);
      }
    }
  }
}

export const chatRateLimiter = new SlidingWindowRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: DEFAULT_MAX_REQUESTS,
  maxKeys: DEFAULT_MAX_KEYS,
});

export const askRateLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  maxKeys: DEFAULT_MAX_KEYS,
});

export const pushRateLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  maxKeys: DEFAULT_MAX_KEYS,
});
