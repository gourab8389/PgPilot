import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Response } from 'express';
import { Env } from '../../config/env.schema';
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE_PATH,
  SESSION_HINT_COOKIE,
} from '../auth.constants';

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

/** Writes and clears the httpOnly session cookies (spx_at, spx_rt) and the spx_s UI hint. */
@Injectable()
export class SessionCookiesService {
  private readonly base: CookieOptions;
  private readonly accessMaxAgeMs: number;
  private readonly refreshMaxAgeMs: number;

  constructor(config: ConfigService<Env, true>) {
    this.base = {
      httpOnly: true,
      secure: config.get('NODE_ENV', { infer: true }) === 'production',
      sameSite: 'lax',
      domain: config.get('COOKIE_DOMAIN', { infer: true }),
    };
    this.accessMaxAgeMs = config.get('JWT_ACCESS_TTL', { infer: true }) * 1000;
    this.refreshMaxAgeMs = config.get('JWT_REFRESH_TTL', { infer: true }) * 1000;
  }

  set(res: Response, tokens: SessionTokens): void {
    res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, {
      ...this.base,
      path: '/',
      maxAge: this.accessMaxAgeMs,
    });
    res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, {
      ...this.base,
      path: REFRESH_TOKEN_COOKIE_PATH,
      maxAge: this.refreshMaxAgeMs,
    });
    // Readable by JS on purpose: lets the web app route signed-in users without an API call.
    res.cookie(SESSION_HINT_COOKIE, '1', {
      ...this.base,
      httpOnly: false,
      path: '/',
      maxAge: this.refreshMaxAgeMs,
    });
  }

  clear(res: Response): void {
    res.clearCookie(ACCESS_TOKEN_COOKIE, { ...this.base, path: '/' });
    res.clearCookie(REFRESH_TOKEN_COOKIE, { ...this.base, path: REFRESH_TOKEN_COOKIE_PATH });
    res.clearCookie(SESSION_HINT_COOKIE, { ...this.base, httpOnly: false, path: '/' });
  }
}
