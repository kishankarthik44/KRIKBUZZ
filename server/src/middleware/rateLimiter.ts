import type { NextFunction, Request, Response } from 'express';

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  count: number;
}

/**
 * Exact rolling-window rate limiter.
 * Tracks timestamps per key within `(now - windowMs, now]` and purges expired entries.
 */
export class RollingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxTrackedKeys = 5000;

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  private sweepIfLarge(now: number): void {
    if (this.buckets.size <= this.maxTrackedKeys) return;
    const cutoff = now - this.windowMs;
    for (const [k, timestamps] of this.buckets) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, active);
      }
    }
  }

  private prune(key: string, now: number): number[] {
    const existing = this.buckets.get(key);
    if (!existing || existing.length === 0) {
      return [];
    }
    const cutoff = now - this.windowMs;
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else if (active.length !== existing.length) {
      this.buckets.set(key, active);
    }
    return active;
  }

  /**
   * Checks whether `key` is currently within its quota without consuming a slot.
   */
  peek(key: string): RateLimitCheckResult {
    const now = this.nowFn();
    const active = this.prune(key, now);
    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs,
        count: active.length,
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterMs: 0,
      count: active.length,
    };
  }

  /**
   * Records a request timestamp for `key` (call after `peek` succeeds, or use `consume`).
   */
  record(key: string): void {
    const now = this.nowFn();
    this.sweepIfLarge(now);
    const active = this.prune(key, now);
    active.push(now);
    this.buckets.set(key, active);
  }

  /**
   * Atomically checks and consumes one request slot for `key`.
   */
  consume(key: string): RateLimitCheckResult {
    const status = this.peek(key);
    if (!status.allowed) {
      return status;
    }
    this.record(key);
    return {
      allowed: true,
      remaining: Math.max(0, status.remaining - 1),
      retryAfterMs: 0,
      count: status.count + 1,
    };
  }

  clear(): void {
    this.buckets.clear();
  }
}

export function createIpRateLimitMiddleware(options: {
  limiter: RollingWindowRateLimiter;
  errorCode: string;
  message: string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const result = options.limiter.consume(ip);
    if (!result.allowed) {
      const retrySeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(retrySeconds));
      res.status(429).json({
        error: options.errorCode,
        message: options.message,
        retryAfterMs: result.retryAfterMs,
      });
      return;
    }
    next();
  };
}
