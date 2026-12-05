import { DocumentBuilder } from '@nestjs/swagger';
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from './auth.constants';

/** OpenAPI security scheme names used with @ApiCookieAuth / @ApiBearerAuth. */
export const ACCESS_COOKIE_AUTH = 'access-cookie';
export const REFRESH_COOKIE_AUTH = 'refresh-cookie';
export const BEARER_AUTH = 'bearer';

/** Registers the session cookie and bearer security schemes on the OpenAPI document. */
export function addAuthSchemes(builder: DocumentBuilder): DocumentBuilder {
  return builder
    .addCookieAuth(
      ACCESS_TOKEN_COOKIE,
      {
        type: 'apiKey',
        in: 'cookie',
        name: ACCESS_TOKEN_COOKIE,
        description: 'httpOnly access token cookie set by signup/login/refresh (15 minutes).',
      },
      ACCESS_COOKIE_AUTH,
    )
    .addCookieAuth(
      REFRESH_TOKEN_COOKIE,
      {
        type: 'apiKey',
        in: 'cookie',
        name: REFRESH_TOKEN_COOKIE,
        description: 'httpOnly refresh token cookie, sent only to /v1/auth (30 days).',
      },
      REFRESH_COOKIE_AUTH,
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Access token in the Authorization header (SDKs and API clients).',
      },
      BEARER_AUTH,
    );
}
