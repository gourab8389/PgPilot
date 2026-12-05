export const ACCESS_TOKEN_COOKIE = 'spx_at';
export const REFRESH_TOKEN_COOKIE = 'spx_rt';
/**
 * Non-httpOnly "a session probably exists" hint for the web app's routing (value is always 1).
 * It carries no secret and the API never trusts it.
 */
export const SESSION_HINT_COOKIE = 'spx_s';
/** The refresh cookie is only sent to the auth endpoints. */
export const REFRESH_TOKEN_COOKIE_PATH = '/v1/auth';

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

export const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';
