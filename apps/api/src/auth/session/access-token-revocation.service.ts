import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { Env } from '../../config/env.schema';
import { REDIS } from '../../redis/redis.module';

export const TOKENS_VALID_AFTER_KEY_PREFIX = 'auth:tokens-valid-after:';
/** Keep the marker a little longer than any access token it could invalidate. */
const MARKER_GRACE_SECONDS = 60;

/**
 * Immediate revocation of stateless access tokens. Each user can have a "tokensValidAfter"
 * timestamp (epoch ms) in Redis; access tokens issued before it are rejected by JwtAuthGuard.
 * Access tokens carry a millisecond-precision `iat` so a token issued right after a
 * revocation is never mistaken for one issued before it.
 */
@Injectable()
export class AccessTokenRevocationService {
  private readonly markerTtlSeconds: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.markerTtlSeconds = config.get('JWT_ACCESS_TTL', { infer: true }) + MARKER_GRACE_SECONDS;
  }

  /** Invalidates every access token the user was issued up to now. */
  async revokeAll(userId: string): Promise<void> {
    await this.redis.set(this.key(userId), String(Date.now()), 'EX', this.markerTtlSeconds);
  }

  /** True when a token with this `iat` (seconds, may be fractional) was issued before a revocation. */
  async isRevoked(userId: string, issuedAtSeconds: number): Promise<boolean> {
    const validAfter = await this.redis.get(this.key(userId));
    return validAfter !== null && issuedAtSeconds * 1000 < Number(validAfter);
  }

  private key(userId: string): string {
    return `${TOKENS_VALID_AFTER_KEY_PREFIX}${userId}`;
  }
}
