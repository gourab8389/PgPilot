import { signHs256, signProjectKey } from '@pg-pilot/types/project-keys';
import { authenticate, extractToken, mintInternalToken, namespacedRole } from './auth';
import type { ProjectInfo } from './directory';
import { resolveRef } from './app';
import { corsOrigin, hit, Metrics } from './limits';

const REF = 'abcdefghijklmnopqrst';
const OTHER = 'tsrqponmlkjihgfedcba';
const SECRET = 'project-secret-'.repeat(4);
const NOW = 1_800_000_000;

const project = (overrides: Partial<ProjectInfo> = {}): ProjectInfo => ({
  projectId: 'p1',
  ref: REF,
  status: 'ACTIVE',
  tier: 'STARTER',
  instanceId: 'i1',
  roleName: 'spx_u_abc',
  agentUrl: 'http://127.0.0.1:4100',
  jwtSecret: SECRET,
  dataApi: { enabled: true, exposedSchemas: ['public'], maxRows: 1000, corsOrigins: [], internalSecret: 'x'.repeat(40) },
  realtime: { enabled: true, tables: ['public.notes'] },
  loadedAt: Date.now(),
  ...overrides,
});

describe('key verification', () => {
  const anon = signProjectKey(SECRET, { ref: REF, role: 'anon', iat: NOW - 10 });
  const service = signProjectKey(SECRET, { ref: REF, role: 'service_role', iat: NOW - 10 });

  it('maps the platform keys to their roles', () => {
    expect(authenticate(anon, project(), NOW)?.role).toBe('anon');
    expect(authenticate(service, project(), NOW)?.role).toBe('service_role');
  });

  it('rejects a key of another project (wrong ref), a rotated secret and garbage', () => {
    const foreign = signProjectKey(SECRET, { ref: OTHER, role: 'service_role', iat: NOW - 10 });
    expect(authenticate(foreign, project(), NOW)).toBeNull();
    // Same ref, but signed with the old secret.
    const old = signProjectKey('an-old-secret-'.repeat(4), { ref: REF, role: 'service_role', iat: NOW - 10 });
    expect(authenticate(old, project(), NOW)).toBeNull();
    expect(authenticate('not.a.token', project(), NOW)).toBeNull();
    expect(authenticate('x', project(), NOW)).toBeNull();
  });

  it('rejects an expired key', () => {
    const expired = signProjectKey(SECRET, { ref: REF, role: 'anon', iat: NOW - 11 * 365 * 86_400 });
    expect(authenticate(expired, project(), NOW)).toBeNull();
  });

  it('accepts an end user token with role authenticated, signed by the project, only', () => {
    const user = signHs256(SECRET, { role: 'authenticated', sub: 'user-7', exp: NOW + 60 });
    expect(authenticate(user, project(), NOW)).toMatchObject({ role: 'authenticated', claims: { sub: 'user-7' } });
    const forged = signHs256('another-secret-'.repeat(4), { role: 'authenticated', sub: 'x', exp: NOW + 60 });
    expect(authenticate(forged, project(), NOW)).toBeNull();
    const stale = signHs256(SECRET, { role: 'authenticated', sub: 'x', exp: NOW - 1 });
    expect(authenticate(stale, project(), NOW)).toBeNull();
    // A token cannot claim service_role through the end user path.
    const sneaky = signHs256(SECRET, { role: 'service_role', exp: NOW + 60 });
    expect(authenticate(sneaky, project(), NOW)).toBeNull();
  });

  it('takes the Authorization token before apikey', () => {
    expect(extractToken({ authorization: 'Bearer abc', apikey: 'def' })).toBe('abc');
    expect(extractToken({ apikey: 'def' })).toBe('def');
    expect(extractToken({})).toBeNull();
  });
});

describe('internal token', () => {
  it('carries the namespaced role, never the public one, and expires fast', () => {
    const token = mintInternalToken('i'.repeat(40), 'spx_u_abc', { role: 'anon', keyId: 'k', claims: {} }, 60, NOW);
    const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
    expect(claims).toMatchObject({ role: 'spx_u_abc_anon', spx_role: 'anon', exp: NOW + 60 });
    expect(namespacedRole('b', 'service_role')).toBe('b_svc');
    expect(namespacedRole('b', 'authenticated')).toBe('b_auth');
  });
});

describe('project resolution', () => {
  const env = { GATEWAY_BASE_DOMAIN: 'pg-pilot.example.com', NODE_ENV: 'development' as const };
  it('uses the host in production and ignores path and header', () => {
    const prod = { ...env, NODE_ENV: 'production' as const };
    expect(resolveRef(prod, `${REF}.pg-pilot.example.com`, '/rest/v1/notes?x=1', undefined)).toEqual({
      ref: REF,
      path: '/rest/v1/notes',
    });
    expect(resolveRef(prod, 'localhost:4200', `/p/${REF}/rest/v1/notes`, REF).ref).toBeNull();
    expect(resolveRef(prod, 'evil.pg-pilot.example.com', '/rest/v1', undefined).ref).toBeNull();
  });
  it('accepts /p/<ref> and x-spernix-ref in development', () => {
    expect(resolveRef(env, 'localhost:4200', `/p/${REF}/rest/v1/notes?a=b`, undefined)).toEqual({
      ref: REF,
      path: '/rest/v1/notes',
    });
    expect(resolveRef(env, 'localhost:4200', '/rest/v1/notes', REF).ref).toBe(REF);
    expect(resolveRef(env, 'localhost:4200', '/rest/v1/notes', 'bad').ref).toBeNull();
  });
});

describe('cors', () => {
  it('echoes only configured origins', () => {
    expect(corsOrigin('https://a.test', ['https://a.test'])).toBe('https://a.test');
    expect(corsOrigin('https://b.test', ['https://a.test'])).toBeNull();
    expect(corsOrigin('https://b.test', ['*'])).toBe('*');
    expect(corsOrigin(undefined, ['*'])).toBeNull();
    expect(corsOrigin('https://a.test', [])).toBeNull();
  });
});

describe('rate limit window', () => {
  it('counts per window and reports when it resets', async () => {
    const counts = new Map<string, number>();
    const redis = {
      incr: async (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)!,
      expire: async () => 1,
    };
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await hit(redis as never, 'p:x', 3, 60, 61_000));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[3]!.resetSeconds).toBe(59);
    // The next window starts again from zero.
    expect((await hit(redis as never, 'p:x', 3, 60, 121_000)).allowed).toBe(true);
  });

  it('keeps counters bounded', () => {
    const metrics = new Metrics();
    for (let i = 0; i < 6000; i++) metrics.record(`ref${i}`, 'rest', 200, 1);
    expect(metrics.snapshot().length).toBeLessThanOrEqual(5000);
  });
});
