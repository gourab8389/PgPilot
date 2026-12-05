import { Injectable } from '@nestjs/common';
import { Prisma, UserTokenType } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { generateToken, hashToken } from './token.util';

@Injectable()
export class UserTokenService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates a single-use token and invalidates any unused token of the same type for the user,
   * so only the most recently emailed link works. Returns the raw token for the email link.
   */
  async create(
    userId: string,
    type: UserTokenType,
    ttlMs: number,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<string> {
    const now = new Date();
    await db.userToken.updateMany({
      where: { userId, type, usedAt: null },
      data: { usedAt: now },
    });
    const { raw, hash } = generateToken();
    await db.userToken.create({
      data: { userId, type, tokenHash: hash, expiresAt: new Date(now.getTime() + ttlMs) },
    });
    return raw;
  }

  /**
   * Marks a valid, unexpired, unused token as used and returns its user id.
   * Returns null for unknown, expired, already used or wrong-type tokens.
   */
  async consume(
    raw: string,
    type: UserTokenType,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<string | null> {
    const now = new Date();
    const token = await db.userToken.findUnique({
      where: { tokenHash: hashToken(raw) },
      select: { id: true, userId: true, type: true },
    });
    if (!token || token.type !== type) return null;

    // Conditional update makes concurrent use of the same token succeed at most once.
    const { count } = await db.userToken.updateMany({
      where: { id: token.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    return count === 1 ? token.userId : null;
  }
}
