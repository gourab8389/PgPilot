import { Inject, Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module';
import { hashToken } from './tokens/token.util';

const MAX_FAILURES = 10;
const FAILURE_WINDOW_SECONDS = 15 * 60;
const LOCK_SECONDS = 15 * 60;
export const LOGIN_ATTEMPTS_KEY_PREFIX = 'auth:login-';

/**
 * Per-email brute-force protection: 10 failed logins within 15 minutes lock the email
 * for 15 minutes. Emails are hashed so Redis never holds them in clear text.
 */
@Injectable()
export class LoginAttemptsService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async isLocked(email: string): Promise<boolean> {
    return (await this.redis.exists(this.lockKey(email))) === 1;
  }

  /** Counts a failure; returns true when this failure triggered the lock. */
  async recordFailure(email: string): Promise<boolean> {
    const failuresKey = this.failuresKey(email);
    const results = await this.redis
      .multi()
      .incr(failuresKey)
      .expire(failuresKey, FAILURE_WINDOW_SECONDS, 'NX')
      .exec();
    const failures = Number(results?.[0]?.[1] ?? 0);
    if (failures < MAX_FAILURES) return false;

    await this.redis
      .multi()
      .set(this.lockKey(email), '1', 'EX', LOCK_SECONDS)
      .del(failuresKey)
      .exec();
    return true;
  }

  /** Clears failures and any lock (successful login or password reset). */
  async clear(email: string): Promise<void> {
    await this.redis.del(this.failuresKey(email), this.lockKey(email));
  }

  private failuresKey(email: string): string {
    return `${LOGIN_ATTEMPTS_KEY_PREFIX}failures:${hashToken(email)}`;
  }

  private lockKey(email: string): string {
    return `${LOGIN_ATTEMPTS_KEY_PREFIX}lock:${hashToken(email)}`;
  }
}
