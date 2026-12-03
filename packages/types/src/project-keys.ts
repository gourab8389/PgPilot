import { createHmac, timingSafeEqual } from 'node:crypto';

export const PROJECT_KEY_ROLES = ['anon', 'service_role'] as const;
export type ProjectKeyRole = (typeof PROJECT_KEY_ROLES)[number];

export const PROJECT_KEY_ISSUER = 'spernix';
/** API keys live for 10 years. */
export const PROJECT_KEY_TTL_SECONDS = 10 * 365 * 86_400;

export interface ProjectKeyClaims {
  iss: string;
  ref: string;
  role: ProjectKeyRole;
  iat: number;
  exp: number;
}

const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

function signature(secret: string, signingInput: string): string {
  return createHmac('sha256', secret).update(signingInput).digest('base64url');
}

/** HS256 JWT with the project's claims. `iat` is passed in so keys are stable until rotated. */
export function signProjectKey(
  secret: string,
  claims: { ref: string; role: ProjectKeyRole; iat: number },
): string {
  const payload: ProjectKeyClaims = {
    iss: PROJECT_KEY_ISSUER,
    ref: claims.ref,
    role: claims.role,
    iat: claims.iat,
    exp: claims.iat + PROJECT_KEY_TTL_SECONDS,
  };
  const input = `${HEADER}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${input}.${signature(secret, input)}`;
}

/** Reads the claims WITHOUT checking the signature: only to find which project's secret to use. */
export function peekProjectKeyClaims(token: string): Partial<ProjectKeyClaims> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as unknown;
    return typeof claims === 'object' && claims !== null
      ? (claims as Partial<ProjectKeyClaims>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Verifies algorithm (HS256 only), signature, issuer, ref, role and expiry.
 * Returns the claims, or null for any problem.
 */
export function verifyProjectKeyToken(
  token: string,
  secret: string,
  expectedRef: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): ProjectKeyClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER) return null;
  const expected = Buffer.from(signature(secret, `${parts[0]}.${parts[1]}`));
  const actual = Buffer.from(parts[2]!);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  const claims = peekProjectKeyClaims(token);
  if (!claims) return null;
  if (claims.iss !== PROJECT_KEY_ISSUER || claims.ref !== expectedRef) return null;
  if (!PROJECT_KEY_ROLES.includes(claims.role as ProjectKeyRole)) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) return null;
  if (typeof claims.iat !== 'number' || claims.iat > nowSeconds + 60) return null;
  return claims as ProjectKeyClaims;
}

// --- Generic HS256 tokens (internal gateway tokens and project signed end-user tokens) ------------

/** Signs any claims as an HS256 JWT. */
export function signHs256(secret: string, claims: Record<string, unknown>): string {
  const input = `${HEADER}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${input}.${signature(secret, input)}`;
}

/** Verifies HS256 signature and `exp` (required). Returns the claims or null. */
export function verifyHs256(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER) return null;
  const expected = Buffer.from(signature(secret, `${parts[0]}.${parts[1]}`));
  const actual = Buffer.from(parts[2]!);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  const claims = peekProjectKeyClaims(token) as Record<string, unknown> | null;
  if (!claims || typeof claims.exp !== 'number' || claims.exp <= nowSeconds) return null;
  return claims;
}
