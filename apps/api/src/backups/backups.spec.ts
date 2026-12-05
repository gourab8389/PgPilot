import { randomBytes } from 'node:crypto';
import { DownloadTokens } from './download-token';
import { computeNextRun } from './schedule';

describe('computeNextRun', () => {
  const at = (iso: string) => new Date(iso);

  it('daily: the next hour boundary, today or tomorrow', () => {
    expect(computeNextRun('DAILY', 3, at('2026-11-04T01:00:00Z')).toISOString()).toBe(
      '2026-11-04T03:00:00.000Z',
    );
    expect(computeNextRun('DAILY', 3, at('2026-11-04T03:00:00Z')).toISOString()).toBe(
      '2026-11-05T03:00:00.000Z',
    );
    expect(computeNextRun('DAILY', 3, at('2026-11-04T23:59:59Z')).toISOString()).toBe(
      '2026-11-05T03:00:00.000Z',
    );
    expect(computeNextRun('DAILY', 0, at('2026-12-31T12:00:00Z')).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });

  it('weekly: Sundays at the hour', () => {
    // 2026-11-04 is a Wednesday; the next Sunday is 2026-11-08.
    expect(computeNextRun('WEEKLY', 5, at('2026-11-04T10:00:00Z')).toISOString()).toBe(
      '2026-11-08T05:00:00.000Z',
    );
    // On Sunday before the hour: later that day. After it: next week.
    expect(computeNextRun('WEEKLY', 5, at('2026-11-08T04:00:00Z')).toISOString()).toBe(
      '2026-11-08T05:00:00.000Z',
    );
    expect(computeNextRun('WEEKLY', 5, at('2026-11-08T05:00:00Z')).toISOString()).toBe(
      '2026-11-15T05:00:00.000Z',
    );
  });

  it('is always in the future', () => {
    for (let hour = 0; hour < 24; hour++) {
      const now = new Date();
      for (const preset of ['DAILY', 'WEEKLY'] as const) {
        expect(computeNextRun(preset, hour, now).getTime()).toBeGreaterThan(now.getTime());
      }
    }
  });
});

describe('DownloadTokens', () => {
  const tokens = new DownloadTokens(randomBytes(32));
  const claims = {
    kind: 'backup' as const,
    id: 'b1',
    userId: 'u1',
    exp: Math.floor(Date.now() / 1000) + 300,
  };

  it('verifies what it signed', () => {
    expect(tokens.verify(tokens.sign(claims))).toEqual(claims);
  });

  it('rejects expired, tampered, foreign-key and malformed tokens', () => {
    const token = tokens.sign(claims);
    expect(tokens.verify(token, (claims.exp + 1) * 1000)).toBeNull();
    const [payload, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, id: 'other' })).toString('base64url');
    expect(tokens.verify(`${forged}.${signature}`)).toBeNull();
    expect(
      tokens.verify(`${payload}.${signature![0] === 'A' ? 'B' : 'A'}${signature!.slice(1)}`),
    ).toBeNull();
    expect(new DownloadTokens(randomBytes(32)).verify(token)).toBeNull();
    for (const bad of ['', 'x', 'a.b.c', `${payload}.`, '.sig'])
      expect(tokens.verify(bad)).toBeNull();
  });
});
