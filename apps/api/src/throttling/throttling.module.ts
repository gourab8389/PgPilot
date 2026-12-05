import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module';
import { RedisThrottlerStorage } from './redis-throttler.storage';

/** Per-route limits for sensitive endpoints, applied with @Throttle({ default: ... }). */
export const RATE_LIMITS = {
  login: { default: { limit: 5, ttl: 60_000 } },
  signup: { default: { limit: 5, ttl: 60_000 } },
  forgotPassword: { default: { limit: 3, ttl: 60_000 } },
  resendVerification: { default: { limit: 3, ttl: 60_000 } },
  createInvitation: { default: { limit: 20, ttl: 60_000 } },
  resendInvitation: { default: { limit: 5, ttl: 60_000 } },
  // Revealing secrets: 10 per minute per user.
  reveal: { default: { limit: 10, ttl: 60_000 } },
  // SQL queries from the editor: 60 per minute per user.
  query: { default: { limit: 60, ttl: 60_000 } },
  // Signing upload and download URLs: 120 per minute per user (a folder upload signs many).
  storageSign: { default: { limit: 120, ttl: 60_000 } },
  // Creating storage keys (each one reveals a secret): 20 per minute per user.
  storageKey: { default: { limit: 20, ttl: 60_000 } },
  invitationPreview: { default: { limit: 10, ttl: 60_000 } },
} as const;

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        // Global default: 100 requests per minute per user/IP. Override per route with @Throttle().
        throttlers: [{ name: 'default', ttl: 60_000, limit: 100 }],
        storage: new RedisThrottlerStorage(redis),
        errorMessage: 'Too many requests. Please try again later.',
      }),
    }),
  ],
})
export class ThrottlingModule {}
