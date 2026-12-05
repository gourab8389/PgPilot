import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { Env } from '../../config/env.schema';
import {
  AccessTokenRevocationService,
  TOKENS_VALID_AFTER_KEY_PREFIX,
} from './access-token-revocation.service';

class FakeRedis {
  readonly values = new Map<string, string>();
  readonly ttls = new Map<string, number>();

  async set(key: string, value: string, _mode: 'EX', seconds: number): Promise<'OK'> {
    this.values.set(key, value);
    this.ttls.set(key, seconds);
    return 'OK';
  }

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
}

describe('AccessTokenRevocationService', () => {
  const accessTtlSeconds = 900;
  let redis: FakeRedis;
  let service: AccessTokenRevocationService;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-23T12:00:00.500Z') });
    redis = new FakeRedis();
    const config = { get: () => accessTtlSeconds } as unknown as ConfigService<Env, true>;
    service = new AccessTokenRevocationService(redis as unknown as Redis, config);
  });

  afterEach(() => jest.useRealTimers());

  it('does not revoke anything for a user without a marker', async () => {
    expect(await service.isRevoked('user-1', Date.now() / 1000 - 60)).toBe(false);
  });

  it('stores the revocation time per user with a TTL just above the access token TTL', async () => {
    await service.revokeAll('user-1');

    const key = `${TOKENS_VALID_AFTER_KEY_PREFIX}user-1`;
    expect(redis.values.get(key)).toBe(String(Date.now()));
    expect(redis.ttls.get(key)).toBeGreaterThan(accessTtlSeconds);
  });

  it('rejects tokens issued before the revocation and accepts tokens issued after it', async () => {
    const issuedBefore = Date.now() / 1000 - 0.001;
    await service.revokeAll('user-1');
    jest.advanceTimersByTime(1);
    const issuedAfter = Date.now() / 1000;

    expect(await service.isRevoked('user-1', issuedBefore)).toBe(true);
    // Same wall-clock second as the revocation, but later: still valid thanks to ms precision.
    expect(Math.floor(issuedAfter)).toBe(Math.floor(issuedBefore));
    expect(await service.isRevoked('user-1', issuedAfter)).toBe(false);
  });

  it('only affects the revoked user', async () => {
    await service.revokeAll('user-1');

    expect(await service.isRevoked('user-2', Date.now() / 1000 - 60)).toBe(false);
  });
});
