import { createHash } from 'node:crypto';
import type { GatewayRole } from '@pg-pilot/types';
import {
  peekProjectKeyClaims,
  signHs256,
  verifyHs256,
  verifyProjectKeyToken,
} from '@pg-pilot/types/project-keys';
import type { ProjectInfo } from './directory';

export interface Principal {
  role: GatewayRole;
  /** Stable id of the key (for rate limits and logs). Never the key itself. */
  keyId: string;
  /** Claims passed on to policies (`sub` for end users). */
  claims: Record<string, unknown>;
}

/** The token from `apikey` or `Authorization: Bearer`, in that order of preference. */
export function extractToken(headers: Record<string, string | string[] | undefined>): string | null {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const bearer = first(headers.authorization)?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const key = first(headers.apikey);
  // Two tokens are allowed (apikey identifies the project, Authorization the user): the
  // Authorization token wins when it verifies, so an end user JWT can ride with the anon key.
  return bearer ?? key ?? null;
}

/**
 * anon / service_role keys (issued by the platform), or an end user JWT with role "authenticated"
 * signed with the project's secret. Anything else is rejected.
 */
export function authenticate(
  token: string,
  project: ProjectInfo,
  nowSeconds = Math.floor(Date.now() / 1000),
): Principal | null {
  const keyId = createHash('sha256').update(token).digest('hex').slice(0, 16);
  const peek = peekProjectKeyClaims(token);
  if (!peek) return null;
  if (peek.iss === 'spernix') {
    const claims = verifyProjectKeyToken(token, project.jwtSecret, project.ref, nowSeconds);
    return claims ? { role: claims.role, keyId, claims: {} } : null;
  }
  if ((peek as { role?: unknown }).role === 'authenticated') {
    const claims = verifyHs256(token, project.jwtSecret, nowSeconds);
    if (!claims || claims.role !== 'authenticated') return null;
    const { sub, email } = claims as { sub?: unknown; email?: unknown };
    return {
      role: 'authenticated',
      keyId,
      claims: {
        ...(typeof sub === 'string' ? { sub } : {}),
        ...(typeof email === 'string' ? { email } : {}),
      },
    };
  }
  return null;
}

const authCache = new WeakMap<ProjectInfo, Map<string, { principal: Principal | null; until: number }>>();

/**
 * `authenticate` with a short memo. It lives on the ProjectInfo object, which the directory
 * replaces every few seconds and on every key rotation, so a rotated key stops working at once.
 */
export function cachedAuthenticate(token: string, project: ProjectInfo, now = Date.now()): Principal | null {
  let memo = authCache.get(project);
  if (!memo) authCache.set(project, (memo = new Map()));
  const hit = memo.get(token);
  if (hit && hit.until > now) return hit.principal;
  const principal = authenticate(token, project, Math.floor(now / 1000));
  const exp = Number((peekProjectKeyClaims(token) as { exp?: unknown } | null)?.exp ?? 0);
  const until = Math.min(now + 4000, exp > 0 ? exp * 1000 : Infinity);
  if (memo.size > 500) memo.clear();
  memo.set(token, { principal, until });
  return principal;
}

/** Roles of a project's database, derived from its login role (same rule as the agent). */
export const namespacedRole = (roleBase: string, role: GatewayRole) =>
  `${roleBase}_${role === 'anon' ? 'anon' : role === 'authenticated' ? 'auth' : 'svc'}`;

/** The short lived token PostgREST trusts. Only the gateway and that PostgREST know the secret. */
const tokenCache = new WeakMap<ProjectInfo, Map<string, { token: string; until: number }>>();

/** One internal token per identity is reused for 20 s of its 60 s life (saves an HMAC per request). */
export function internalTokenFor(project: ProjectInfo, principal: Principal, ttlSeconds: number, now = Date.now()): string {
  let memo = tokenCache.get(project);
  if (!memo) tokenCache.set(project, (memo = new Map()));
  const id = `${principal.role}|${String(principal.claims.sub ?? '')}|${String(principal.claims.email ?? '')}`;
  const hit = memo.get(id);
  if (hit && hit.until > now) return hit.token;
  const token = mintInternalToken(project.dataApi.internalSecret!, project.roleName!, principal, ttlSeconds, Math.floor(now / 1000));
  if (memo.size > 500) memo.clear();
  memo.set(id, { token, until: now + 20_000 });
  return token;
}

export function mintInternalToken(
  internalSecret: string,
  roleBase: string,
  principal: Principal,
  ttlSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  return signHs256(internalSecret, {
    ...principal.claims,
    role: namespacedRole(roleBase, principal.role),
    spx_role: principal.role,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  });
}
