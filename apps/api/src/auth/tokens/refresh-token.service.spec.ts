import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.schema';
import { UserStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RequestContext } from '../auth.types';
import { AccessTokenRevocationService } from '../session/access-token-revocation.service';
import { classifyRefreshToken, RefreshTokenService } from './refresh-token.service';
import { hashToken } from './token.util';

const HOUR = 60 * 60 * 1000;
const ctx: RequestContext = { ip: '127.0.0.1', userAgent: 'jest', requestId: 'req-1' };

describe('classifyRefreshToken', () => {
  const now = new Date('2026-10-23T12:00:00Z');

  it('is "missing" when no token matches', () => {
    expect(classifyRefreshToken(null, now)).toBe('missing');
  });

  it('is "active" when not revoked and not expired', () => {
    expect(
      classifyRefreshToken({ revokedAt: null, expiresAt: new Date(now.getTime() + HOUR) }, now),
    ).toBe('active');
  });

  it('is "expired" once expiresAt has passed', () => {
    expect(classifyRefreshToken({ revokedAt: null, expiresAt: now }, now)).toBe('expired');
  });

  it('is "reused" when a revoked token is presented, even if also expired', () => {
    const revokedAt = new Date(now.getTime() - HOUR);
    expect(
      classifyRefreshToken({ revokedAt, expiresAt: new Date(now.getTime() + HOUR) }, now),
    ).toBe('reused');
    expect(classifyRefreshToken({ revokedAt, expiresAt: revokedAt }, now)).toBe('reused');
  });
});

describe('RefreshTokenService.rotate', () => {
  const raw = 'presented-refresh-token';
  let refreshToken: { findUnique: jest.Mock; updateMany: jest.Mock; create: jest.Mock };
  let service: RefreshTokenService;
  let accessTokens: { revokeAll: jest.Mock };

  function stored(overrides: Record<string, unknown> = {}) {
    return {
      id: 'token-1',
      userId: 'user-1',
      familyId: 'family-1',
      tokenHash: hashToken(raw),
      expiresAt: new Date(Date.now() + HOUR),
      revokedAt: null,
      user: { status: UserStatus.ACTIVE },
      ...overrides,
    };
  }

  beforeEach(() => {
    refreshToken = {
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'token-2' }),
    };
    const prisma = {
      refreshToken,
      $transaction: (fn: (tx: unknown) => unknown) => fn({ refreshToken }),
    } as unknown as PrismaService;
    const config = { get: () => 30 * 24 * 3600 } as unknown as ConfigService<Env, true>;
    accessTokens = { revokeAll: jest.fn() };
    service = new RefreshTokenService(
      prisma,
      accessTokens as unknown as AccessTokenRevocationService,
      config,
    );
  });

  it('looks tokens up by hash, never by raw value', async () => {
    refreshToken.findUnique.mockResolvedValue(stored());

    await service.rotate(raw, ctx);

    expect(refreshToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashToken(raw) } }),
    );
  });

  it('issues a new token in the same family and revokes the old one', async () => {
    refreshToken.findUnique.mockResolvedValue(stored());

    const next = await service.rotate(raw, ctx);

    expect(next).toMatchObject({ id: 'token-2', userId: 'user-1', familyId: 'family-1' });
    expect(next.raw).not.toBe(raw);
    const created = refreshToken.create.mock.calls[0][0].data;
    expect(created).toMatchObject({
      userId: 'user-1',
      familyId: 'family-1',
      tokenHash: hashToken(next.raw),
    });
    expect(refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'token-1', revokedAt: null },
      data: { revokedAt: expect.any(Date), replacedByTokenId: 'token-2' },
    });
  });

  it('revokes the whole family and rejects when a revoked token is reused', async () => {
    refreshToken.findUnique.mockResolvedValue(stored({ revokedAt: new Date() }));

    await expect(service.rotate(raw, ctx)).rejects.toBeInstanceOf(UnauthorizedException);

    expect(refreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'family-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects an expired token without revoking the family', async () => {
    refreshToken.findUnique.mockResolvedValue(stored({ expiresAt: new Date(Date.now() - 1) }));

    await expect(service.rotate(raw, ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(refreshToken.updateMany).not.toHaveBeenCalled();
    expect(refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects an unknown token', async () => {
    refreshToken.findUnique.mockResolvedValue(null);

    await expect(service.rotate(raw, ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects when a concurrent request already rotated the token', async () => {
    refreshToken.findUnique.mockResolvedValue(stored());
    refreshToken.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.rotate(raw, ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('revokes the family and rejects when the user is disabled', async () => {
    refreshToken.findUnique.mockResolvedValue(stored({ user: { status: UserStatus.DISABLED } }));

    await expect(service.rotate(raw, ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { familyId: 'family-1', revokedAt: null } }),
    );
    expect(accessTokens.revokeAll).toHaveBeenCalledWith('user-1');
    expect(refreshToken.create).not.toHaveBeenCalled();
  });
});
