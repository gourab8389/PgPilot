import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuditService } from '../audit/audit.service';
import {
  MembershipRole,
  OrganizationType,
  Prisma,
  User,
  UserStatus,
  UserTokenType,
} from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  EMAIL_VERIFICATION_TTL_MS,
  INVALID_CREDENTIALS_MESSAGE,
  PASSWORD_RESET_TTL_MS,
} from './auth.constants';
import { RequestContext } from './auth.types';
import { LoginDto, ResetPasswordDto, SignupDto } from './dto/auth-request.dto';
import { AuthUserDto, MeDto } from './dto/auth-response.dto';
import { LoginAttemptsService } from './login-attempts.service';
import { PasswordService } from './password/password.service';
import { AccessTokenRevocationService } from './session/access-token-revocation.service';
import { SessionTokens } from './session/session-cookies.service';
import { nextAvailableSlug, slugify } from './slug.util';
import { RefreshTokenService } from './tokens/refresh-token.service';
import { hashToken } from './tokens/token.util';
import { UserTokenService } from './tokens/user-token.service';

const DUPLICATE_EMAIL_MESSAGE = 'An account with this email already exists';
const INVALID_TOKEN_MESSAGE = 'Invalid or expired token';
/** Retries when a concurrent signup claims the same organization slug. */
const MAX_SIGNUP_ATTEMPTS = 3;

export interface AuthResult {
  user: AuthUserDto;
  session: SessionTokens;
}

type LoginFailureReason = 'unknown_email' | 'wrong_password' | 'locked' | 'disabled';

function toAuthUser(user: Pick<User, 'id' | 'email' | 'name' | 'emailVerifiedAt'>): AuthUserDto {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerifiedAt !== null,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly passwords: PasswordService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly userTokens: UserTokenService,
    private readonly loginAttempts: LoginAttemptsService,
    private readonly accessTokens: AccessTokenRevocationService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  async signup(dto: SignupDto, ctx: RequestContext): Promise<AuthResult> {
    this.passwords.assertAcceptable(dto.password, dto.email);
    if (await this.emailExists(dto.email)) throw new ConflictException(DUPLICATE_EMAIL_MESSAGE);

    const passwordHash = await this.passwords.hash(dto.password);
    const { user, organization, verificationToken } = await this.createAccount(dto, passwordHash);

    this.mail.sendVerificationEmail(user.email, user.name, verificationToken, {
      requestId: ctx.requestId,
      userId: user.id,
    });
    await this.audit.record({
      action: 'auth.signup',
      actorUserId: user.id,
      organizationId: organization.id,
      targetType: 'user',
      targetId: user.id,
      ctx,
    });
    return { user: toAuthUser(user), session: await this.createSession(user.id, ctx) };
  }

  async login(dto: LoginDto, ctx: RequestContext): Promise<AuthResult> {
    if (await this.loginAttempts.isLocked(dto.email)) {
      await this.passwords.verifyDummy(dto.password);
      return this.rejectLogin(dto.email, null, 'locked', ctx);
    }

    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user) {
      // Same argon2 cost as a real check, so response time does not reveal unknown emails.
      await this.passwords.verifyDummy(dto.password);
      return this.rejectLogin(dto.email, null, 'unknown_email', ctx);
    }
    if (!(await this.passwords.verify(user.passwordHash, dto.password))) {
      return this.rejectLogin(dto.email, user.id, 'wrong_password', ctx);
    }
    if (user.status !== UserStatus.ACTIVE) {
      await this.accessTokens.revokeAll(user.id);
      await this.recordLoginFailure(dto.email, user.id, 'disabled', ctx);
      throw new ForbiddenException('This account has been disabled');
    }

    await this.loginAttempts.clear(dto.email);
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record({
      action: 'auth.login',
      actorUserId: user.id,
      targetType: 'user',
      targetId: user.id,
      ctx,
    });
    return { user: toAuthUser(user), session: await this.createSession(user.id, ctx) };
  }

  async refresh(rawRefreshToken: string | undefined, ctx: RequestContext): Promise<SessionTokens> {
    if (!rawRefreshToken) throw new UnauthorizedException('Invalid or expired session');
    const next = await this.refreshTokens.rotate(rawRefreshToken, ctx);
    return { accessToken: await this.signAccessToken(next.userId), refreshToken: next.raw };
  }

  /** Revokes the presented refresh token, if it is still active. */
  async logout(rawRefreshToken: string | undefined, ctx: RequestContext): Promise<void> {
    const userId = rawRefreshToken ? await this.refreshTokens.revoke(rawRefreshToken) : null;
    if (!userId) return;
    await this.audit.record({
      action: 'auth.logout',
      actorUserId: userId,
      targetType: 'user',
      targetId: userId,
      metadata: { scope: 'current' },
      ctx,
    });
  }

  async logoutAll(userId: string, ctx: RequestContext): Promise<void> {
    const revokedSessions = await this.refreshTokens.revokeAllForUser(userId);
    await this.accessTokens.revokeAll(userId);
    await this.audit.record({
      action: 'auth.logout',
      actorUserId: userId,
      targetType: 'user',
      targetId: userId,
      metadata: { scope: 'all', revokedSessions },
      ctx,
    });
  }

  async verifyEmail(token: string, ctx: RequestContext): Promise<void> {
    const userId = await this.prisma.$transaction(async (tx) => {
      const id = await this.userTokens.consume(token, UserTokenType.EMAIL_VERIFICATION, tx);
      if (!id) return null;
      await tx.user.updateMany({
        where: { id, emailVerifiedAt: null },
        data: { emailVerifiedAt: new Date() },
      });
      return id;
    });
    if (!userId) throw new BadRequestException(INVALID_TOKEN_MESSAGE);

    await this.audit.record({
      action: 'auth.email_verified',
      actorUserId: userId,
      targetType: 'user',
      targetId: userId,
      ctx,
    });
  }

  async resendVerification(userId: string, ctx: RequestContext): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException('Authentication required');
    }
    if (user.emailVerifiedAt) throw new ConflictException('Email address is already verified');

    const token = await this.userTokens.create(
      user.id,
      UserTokenType.EMAIL_VERIFICATION,
      EMAIL_VERIFICATION_TTL_MS,
    );
    this.mail.sendVerificationEmail(user.email, user.name, token, {
      requestId: ctx.requestId,
      userId: user.id,
    });
  }

  /**
   * Starts a password reset in the background and returns immediately, so neither the
   * response nor its timing reveals whether the email belongs to an account.
   */
  forgotPassword(email: string, ctx: RequestContext): void {
    this.sendPasswordReset(email, ctx).catch((error: unknown) => {
      this.logger.error(
        { requestId: ctx.requestId, err: error instanceof Error ? error.message : String(error) },
        'Failed to start password reset',
      );
    });
  }

  /** Sets a new password from a reset token and signs the user out everywhere. */
  async resetPassword(dto: ResetPasswordDto, ctx: RequestContext): Promise<void> {
    const result = await this.prisma.$transaction(async (tx) => {
      const userId = await this.userTokens.consume(dto.token, UserTokenType.PASSWORD_RESET, tx);
      if (!userId) return null;

      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      // Throwing here rolls back, so a rejected password does not burn the token.
      this.passwords.assertAcceptable(dto.newPassword, user.email);
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash: await this.passwords.hash(dto.newPassword) },
      });
      const revokedSessions = await this.refreshTokens.revokeAllForUser(userId, tx);
      return { user, revokedSessions };
    });
    if (!result) throw new BadRequestException(INVALID_TOKEN_MESSAGE);

    await this.accessTokens.revokeAll(result.user.id);
    await this.loginAttempts.clear(result.user.email);
    await this.audit.record({
      action: 'auth.password_reset',
      actorUserId: result.user.id,
      targetType: 'user',
      targetId: result.user.id,
      metadata: { revokedSessions: result.revokedSessions },
      ctx,
    });
  }

  async me(userId: string): Promise<MeDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        memberships: {
          orderBy: { createdAt: 'asc' },
          include: {
            organization: { select: { id: true, name: true, slug: true, type: true } },
          },
        },
      },
    });
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException('Authentication required');
    }
    return {
      ...toAuthUser(user),
      memberships: user.memberships.map(({ organization, role }) => ({ organization, role })),
    };
  }

  /** Records the failure and throws the generic credentials error. */
  private async rejectLogin(
    email: string,
    userId: string | null,
    reason: LoginFailureReason,
    ctx: RequestContext,
  ): Promise<never> {
    await this.recordLoginFailure(email, userId, reason, ctx);
    throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
  }

  private async recordLoginFailure(
    email: string,
    userId: string | null,
    reason: LoginFailureReason,
    ctx: RequestContext,
  ): Promise<void> {
    const lockedNow = reason === 'locked' ? false : await this.loginAttempts.recordFailure(email);
    await this.audit.record({
      action: 'auth.login_failed',
      actorUserId: userId,
      // Unknown emails are referenced by hash so the audit log does not collect them in clear.
      targetType: userId ? 'user' : 'email_hash',
      targetId: userId ?? hashToken(email),
      metadata: { reason, lockedNow },
      ctx,
    });
  }

  private async sendPasswordReset(email: string, ctx: RequestContext): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.status !== UserStatus.ACTIVE) return;

    const token = await this.userTokens.create(
      user.id,
      UserTokenType.PASSWORD_RESET,
      PASSWORD_RESET_TTL_MS,
    );
    this.mail.sendPasswordResetEmail(user.email, user.name, token, {
      requestId: ctx.requestId,
      userId: user.id,
    });
  }

  /** Creates user + PERSONAL organization + OWNER membership + verification token atomically. */
  private async createAccount(dto: SignupDto, passwordHash: string) {
    const baseSlug = slugify(dto.name);
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const taken = await tx.organization.findMany({
            where: { slug: { startsWith: baseSlug } },
            select: { slug: true },
          });
          const user = await tx.user.create({
            data: { email: dto.email, name: dto.name, passwordHash },
          });
          const organization = await tx.organization.create({
            data: {
              name: dto.name,
              slug: nextAvailableSlug(
                baseSlug,
                taken.map(({ slug }) => slug),
              ),
              type: OrganizationType.PERSONAL,
              createdById: user.id,
            },
          });
          await tx.membership.create({
            data: { userId: user.id, organizationId: organization.id, role: MembershipRole.OWNER },
          });
          const verificationToken = await this.userTokens.create(
            user.id,
            UserTokenType.EMAIL_VERIFICATION,
            EMAIL_VERIFICATION_TTL_MS,
            tx,
          );
          return { user, organization, verificationToken };
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // Either the email was registered concurrently, or another signup took the slug.
        if (await this.emailExists(dto.email)) {
          throw new ConflictException(DUPLICATE_EMAIL_MESSAGE);
        }
        if (attempt >= MAX_SIGNUP_ATTEMPTS) throw error;
      }
    }
  }

  private async emailExists(email: string): Promise<boolean> {
    return (await this.prisma.user.count({ where: { email } })) > 0;
  }

  private async createSession(userId: string, ctx: RequestContext): Promise<SessionTokens> {
    const refresh = await this.refreshTokens.issue(userId, ctx);
    return { accessToken: await this.signAccessToken(userId), refreshToken: refresh.raw };
  }

  /**
   * Access token payload is `sub` only (plus the standard iat/exp). `iat` keeps millisecond
   * precision so AccessTokenRevocationService can tell tokens issued just after a revocation apart.
   */
  private signAccessToken(userId: string): Promise<string> {
    return this.jwt.signAsync({ sub: userId, iat: Date.now() / 1000 });
  }
}
