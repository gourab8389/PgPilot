import type { Redis } from 'ioredis';

/** Fixed window counter in Redis: `limit` requests per `windowSeconds`, shared by all gateways. */
export async function hit(
  redis: Redis,
  key: string,
  limit: number,
  windowSeconds = 60,
  nowMs = Date.now(),
): Promise<{ allowed: boolean; remaining: number; resetSeconds: number }> {
  const window = Math.floor(nowMs / 1000 / windowSeconds);
  const redisKey = `gw:rl:${key}:${window}`;
  const count = await redis.incr(redisKey);
  if (count === 1) await redis.expire(redisKey, windowSeconds + 1);
  const resetSeconds = windowSeconds - (Math.floor(nowMs / 1000) % windowSeconds);
  return { allowed: count <= limit, remaining: Math.max(0, limit - count), resetSeconds };
}

/**
 * Several fixed-window counters in ONE Redis round trip (a pipeline). Returns the most restrictive
 * result. The window key carries the time bucket, so refreshing its TTL on every hit is harmless.
 */
export async function hitAll(
  redis: Redis,
  counters: { key: string; limit: number }[],
  windowSeconds = 60,
  nowMs = Date.now(),
): Promise<{ allowed: boolean; remaining: number; resetSeconds: number }> {
  const window = Math.floor(nowMs / 1000 / windowSeconds);
  const pipeline = redis.pipeline();
  for (const { key } of counters) {
    const redisKey = `gw:rl:${key}:${window}`;
    pipeline.incr(redisKey).expire(redisKey, windowSeconds + 1);
  }
  const results = await pipeline.exec();
  if (!results) throw new Error('rate limit pipeline failed');
  let allowed = true;
  let remaining = Number.POSITIVE_INFINITY;
  counters.forEach(({ limit }, index) => {
    const [error, count] = results[index * 2] as [Error | null, number];
    if (error) throw error;
    if (count > limit) allowed = false;
    remaining = Math.min(remaining, Math.max(0, limit - count));
  });
  return { allowed, remaining, resetSeconds: windowSeconds - (Math.floor(nowMs / 1000) % windowSeconds) };
}

/** Request counts and latency per project and status class. Never payloads. */
export class Metrics {
  private readonly counters = new Map<string, { count: number; totalMs: number }>();

  record(ref: string, route: 'rest' | 'storage' | 'realtime', status: number, ms: number): void {
    const key = `${ref}|${route}|${Math.floor(status / 100)}xx`;
    const current = this.counters.get(key) ?? { count: 0, totalMs: 0 };
    current.count++;
    current.totalMs += ms;
    this.counters.set(key, current);
    // A bounded map: a flood of unknown refs cannot grow it (unknown refs never reach here).
    if (this.counters.size > 5000) this.counters.clear();
  }

  snapshot() {
    return [...this.counters.entries()].map(([key, value]) => {
      const [ref, route, status] = key.split('|');
      return { ref, route, status, count: value.count, avgMs: Math.round(value.totalMs / value.count) };
    });
  }
}

/** Allowed CORS origin for a project: the exact origin, "*" when configured, or none. */
export function corsOrigin(origin: string | undefined, allowed: readonly string[]): string | null {
  if (!origin) return null;
  if (allowed.includes('*')) return '*';
  return allowed.includes(origin) ? origin : null;
}

export const CORS_ALLOW_HEADERS =
  'apikey, authorization, content-type, prefer, range, range-unit, accept-profile, content-profile, x-client-info, x-spernix-client, if-match, if-none-match';
export const CORS_EXPOSE_HEADERS =
  'content-range, content-location, location, preference-applied, etag, x-ratelimit-remaining, x-request-id, retry-after';
