import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { RATE_LIMITS } from '../throttling/throttling.module';
import { INVALID_CREDENTIALS_MESSAGE, REFRESH_TOKEN_COOKIE } from './auth.constants';
import { AuthService } from './auth.service';
import type { AuthenticatedUser, RequestContext } from './auth.types';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import { ReqContext } from './decorators/request-context.decorator';
import {
  ForgotPasswordDto,
  LoginDto,
  ResetPasswordDto,
  SignupDto,
  TokenDto,
} from './dto/auth-request.dto';
import { AuthUserDto, MeDto, MessageDto } from './dto/auth-response.dto';
import { SessionCookiesService } from './session/session-cookies.service';
import { ACCESS_COOKIE_AUTH, BEARER_AUTH, REFRESH_COOKIE_AUTH } from './swagger-auth';

const FORGOT_PASSWORD_MESSAGE =
  'If an account exists for that email, a password reset link has been sent.';
const SETS_COOKIES =
  'Sets the httpOnly spx_at and spx_rt session cookies, plus spx_s=1: a non-httpOnly session hint for UI routing that the API never trusts.';
const CLEARS_COOKIES = 'Clears spx_at, spx_rt and spx_s.';

function refreshCookie(req: Request): string | undefined {
  return req.cookies?.[REFRESH_TOKEN_COOKIE] as string | undefined;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cookies: SessionCookiesService,
  ) {}

  @Public()
  @Throttle(RATE_LIMITS.signup)
  @Post('signup')
  @ApiOperation({
    summary: 'Create an account and personal organization',
    description: SETS_COOKIES,
  })
  @ApiCreatedResponse({ type: AuthUserDto })
  @ApiConflictResponse({ description: 'Email already registered' })
  @ApiTooManyRequestsResponse({ description: '5 requests per minute per IP' })
  async signup(
    @Body() dto: SignupDto,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUserDto> {
    const { user, session } = await this.auth.signup(dto, ctx);
    this.cookies.set(res, session);
    return user;
  }

  @Public()
  @Throttle(RATE_LIMITS.login)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with email and password', description: SETS_COOKIES })
  @ApiOkResponse({ type: AuthUserDto })
  @ApiUnauthorizedResponse({ description: INVALID_CREDENTIALS_MESSAGE })
  @ApiForbiddenResponse({ description: 'Account disabled' })
  @ApiTooManyRequestsResponse({ description: '5 requests per minute per IP' })
  async login(
    @Body() dto: LoginDto,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUserDto> {
    const { user, session } = await this.auth.login(dto, ctx);
    this.cookies.set(res, session);
    return user;
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth(REFRESH_COOKIE_AUTH)
  @ApiOperation({
    summary: 'Rotate the refresh token',
    description: `Uses the spx_rt cookie. ${SETS_COOKIES} Reusing an old refresh token revokes the whole session family.`,
  })
  @ApiNoContentResponse()
  @ApiUnauthorizedResponse({ description: 'Missing, expired, revoked or reused refresh token' })
  async refresh(
    @Req() req: Request,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    try {
      this.cookies.set(res, await this.auth.refresh(refreshCookie(req), ctx));
    } catch (error) {
      this.cookies.clear(res);
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth(REFRESH_COOKIE_AUTH)
  @ApiOperation({
    summary: 'Revoke the current session and clear cookies',
    description: CLEARS_COOKIES,
  })
  @ApiNoContentResponse()
  async logout(
    @Req() req: Request,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(refreshCookie(req), ctx);
    this.cookies.clear(res);
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth(ACCESS_COOKIE_AUTH)
  @ApiBearerAuth(BEARER_AUTH)
  @ApiOperation({
    summary: 'Revoke every session of the current user and clear cookies',
    description: CLEARS_COOKIES,
  })
  @ApiNoContentResponse()
  @ApiUnauthorizedResponse()
  async logoutAll(
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logoutAll(user.id, ctx);
    this.cookies.clear(res);
  }

  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify an email address with the emailed token (valid 24h, single use)',
  })
  @ApiOkResponse({ type: MessageDto })
  @ApiBadRequestResponse({ description: 'Invalid or expired token' })
  async verifyEmail(@Body() dto: TokenDto, @ReqContext() ctx: RequestContext): Promise<MessageDto> {
    await this.auth.verifyEmail(dto.token, ctx);
    return { message: 'Email address verified' };
  }

  @Throttle(RATE_LIMITS.resendVerification)
  @Post('resend-verification')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiCookieAuth(ACCESS_COOKIE_AUTH)
  @ApiBearerAuth(BEARER_AUTH)
  @ApiOperation({ summary: 'Send a new verification email' })
  @ApiAcceptedResponse({ type: MessageDto })
  @ApiConflictResponse({ description: 'Email already verified' })
  @ApiUnauthorizedResponse()
  @ApiTooManyRequestsResponse({ description: '3 requests per minute per user' })
  async resendVerification(
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<MessageDto> {
    await this.auth.resendVerification(user.id, ctx);
    return { message: 'Verification email sent' };
  }

  @Public()
  @Throttle(RATE_LIMITS.forgotPassword)
  @Post('forgot-password')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Request a password reset email',
    description: 'Always returns 202 with the same message, whether or not the account exists.',
  })
  @ApiAcceptedResponse({ type: MessageDto })
  @ApiTooManyRequestsResponse({ description: '3 requests per minute per IP' })
  forgotPassword(@Body() dto: ForgotPasswordDto, @ReqContext() ctx: RequestContext): MessageDto {
    this.auth.forgotPassword(dto.email, ctx);
    return { message: FORGOT_PASSWORD_MESSAGE };
  }

  @Public()
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set a new password with the emailed token (valid 1h, single use)',
    description: 'Signs the user out of every session.',
  })
  @ApiOkResponse({ type: MessageDto })
  @ApiBadRequestResponse({ description: 'Invalid or expired token, or password rejected' })
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<MessageDto> {
    await this.auth.resetPassword(dto, ctx);
    return { message: 'Password updated. Please sign in with your new password.' };
  }

  @Get('me')
  @ApiCookieAuth(ACCESS_COOKIE_AUTH)
  @ApiBearerAuth(BEARER_AUTH)
  @ApiOperation({ summary: 'Current user and their organization memberships' })
  @ApiOkResponse({ type: MeDto })
  @ApiUnauthorizedResponse()
  me(@CurrentUser() user: AuthenticatedUser): Promise<MeDto> {
    return this.auth.me(user.id);
  }
}
