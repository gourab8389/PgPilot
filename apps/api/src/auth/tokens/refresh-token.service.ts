import { randomUUID } from 'node:crypto';
import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.schema';
import { Prisma, UserStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RequestContext } from '../auth.types';
import { AccessTokenRevocationService } from '../session/access-token-revocation.service';
import { generateToken, hashToken } from './token.util';

export type RefreshTokenState = 'missing' | 'active' | 'expired' | 'reused';

/**
 * Decides what a presented refresh token means. A token that was already revoked
 * (rotated or logged out) being presented again is treated as theft: "reused".
 */
export function classifyRefreshToken(
  token: { revokedAt: Date | null; expiresAt: Date } | null,
  now: Date,
): RefreshTokenState {
  if (!token) return 'missing';
  if (token.revokedAt) return 'reused';
  if (token.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'active';
}

export interface IssuedRefreshToken {
  /** Raw token for the cookie; never persisted. */
  raw: string;
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
}

const INVALID_SESSION_MESSAGE = 'Invalid or expired session';

@Injectable()
export class RefreshTokenService {
  private readonly logger = new Logger(RefreshTokenService.name);
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly accessTokens: AccessTokenRevocationService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs = config.get('JWT_REFRESH_TTL', { infer: true }) * 1000;
  }

  /** Issues a new refresh token, starting a new family unless one is given. */
  async issue(
    userId: string,
    ctx: RequestContext,
    familyId: string = randomUUID(),
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<IssuedRefreshToken> {
    const { raw, hash } = generateToken();
    const expiresAt = new Date(Date.now() + this.ttlMs);
    const row = await db.refreshToken.create({
      data: {
        userId,
        familyId,
        tokenHash: hash,
        expiresAt,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      },
    });
    return { raw, id: row.id, userId, familyId, expiresAt };
  }

  /**
   * Exchanges a valid refresh token for a new one in the same family. Presenting a revoked
   * token revokes the whole family. Every failure is a 401.
   */
  async rotate(raw: string, ctx: RequestContext): Promise<IssuedRefreshToken> {
    const now = new Date();
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(raw) },
      include: { user: { select: { status: true } } },
    });

    const state = classifyRefreshToken(existing, now);
    if (state === 'reused' && existing) {
      const revoked = await this.revokeFamily(existing.familyId, now);
      this.logger.warn(
        { requestId: ctx.requestId, userId: existing.userId, familyId: existing.familyId, revoked },
        'Refresh token reuse detected; token family revoked',
      );
    }
    if (state !== 'active' || !existing) throw new UnauthorizedException(INVALID_SESSION_MESSAGE);

    if (existing.user.status !== UserStatus.ACTIVE) {
      await this.revokeFamily(existing.familyId, now);
      await this.accessTokens.revokeAll(existing.userId);
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }

    return this.prisma.$transaction(async (tx) => {
      const next = await this.issue(existing.userId, ctx, existing.familyId, tx);
      // Conditional update: if a concurrent request already rotated this token, this one loses.
      const { count } = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: now, replacedByTokenId: next.id },
      });
      if (count !== 1) throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
      return next;
    });
  }

  /** Revokes one token. Returns its owner, or null when it was unknown or already revoked. */
  async revoke(raw: string): Promise<string | null> {
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(raw) },
      select: { id: true, userId: true },
    });
    if (!token) return null;
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { id: token.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count === 1 ? token.userId : null;
  }

  /** Revokes every active refresh token of a user (all devices). Returns how many were revoked. */
  async revokeAllForUser(
    userId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    const { count } = await db.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  private async revokeFamily(familyId: string, now: Date): Promise<number> {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now },
    });
    return count;
  }
}
