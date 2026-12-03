import { scramSha256Verifier } from '@pg-pilot/types/agent-signing';
import { validateEnv } from '../config/env';
import { STORAGE_TEST_ENV } from '../config/test-env';
import { POSTGRES_IMAGES } from '../docker/images';
import { freePorts, pickPort } from '../docker/ports';
import { containerOptions, POSTGRES_CAPABILITIES } from './postgres-containers';
import { instanceIdSchema, instanceSpecSchema } from './schemas';
import { ident, isSafeIdentifier } from './tenant';
import { postgresServerArgs } from './tuning';

const SPEC = {
  kind: 'DEDICATED_CONTAINER',
  postgresVersion: '16',
  databaseName: 'spx_db_0011aabb',
  roleName: 'spx_u_0011aabb',
  password: 'A'.repeat(32),
  cpuLimit: 1,
  memoryLimitMb: 1024,
  maxConnections: 50,
};

describe('identifier safety', () => {
  it('accepts generated names', () => {
    expect(isSafeIdentifier('spx_db_0011aabbccddeeff')).toBe(true);
    expect(ident('spx_u_01')).toBe('"spx_u_01"');
  });

  it.each([
    ['empty', ''],
    ['too long', 'a'.repeat(41)],
    ['uppercase', 'Users'],
    ['quote', 'a"b'],
    ['semicolon', 'a;drop'],
    ['space', 'a b'],
    ['dash', 'a-b'],
    ['unicode', 'dbé'],
    ['reserved postgres', 'postgres'],
    ['template', 'template1'],
    ['admin role', 'spernix_admin'],
    ['pg_ prefix', 'pg_signal_backend'],
  ])('rejects %s', (_label, name) => {
    expect(isSafeIdentifier(name)).toBe(false);
    expect(() => ident(name)).toThrow(/unsafe identifier/);
  });
});

describe('request validation', () => {
  it('accepts a valid spec', () => {
    expect(instanceSpecSchema.safeParse(SPEC).success).toBe(true);
  });

  it.each([
    ['unknown version', { postgresVersion: '15' }],
    ['latest version', { postgresVersion: 'latest' }],
    ['unknown kind', { kind: 'VM' }],
    ['short password', { password: 'short' }],
    ['password with quote', { password: `${'A'.repeat(30)}'x` }],
    ['zero connections', { maxConnections: 0 }],
    ['fractional memory', { memoryLimitMb: 512.5 }],
    ['too much cpu', { cpuLimit: 64 }],
    ['unknown field', { privileged: true }],
  ])('rejects %s', (_label, change) => {
    expect(instanceSpecSchema.safeParse({ ...SPEC, ...change }).success).toBe(false);
  });

  it('accepts only UUID instance ids', () => {
    expect(instanceIdSchema.safeParse('0199a000-0000-7000-8000-000000000001').success).toBe(true);
    expect(instanceIdSchema.safeParse('../../etc').success).toBe(false);
    expect(instanceIdSchema.safeParse('ABC').success).toBe(false);
  });
});

describe('port allocation', () => {
  const range = { start: 55000, end: 55004 };

  it('never picks a used port and stays in range', () => {
    const used = new Set([55000, 55001, 55003]);
    expect(freePorts(range, used)).toEqual([55002, 55004]);
    for (const r of [0, 0.49, 0.5, 0.99]) {
      expect([55002, 55004]).toContain(pickPort(range, used, () => r));
    }
  });

  it('returns undefined when the range is full', () => {
    expect(pickPort(range, new Set([55000, 55001, 55002, 55003, 55004]))).toBeUndefined();
  });
});

describe('postgres tuning', () => {
  it('sizes memory settings from the limit and reserves admin connections', () => {
    const args = postgresServerArgs({ memoryLimitMb: 1024, maxConnections: 50 });
    expect(args).toContain('shared_buffers=256MB');
    expect(args).toContain('effective_cache_size=768MB');
    expect(args).toContain('max_connections=55');
    expect(args).toContain('statement_timeout=60s');
    expect(args).toContain('idle_in_transaction_session_timeout=300s');
    expect(args.filter((arg) => arg === '-c')).toHaveLength(args.length / 2);
  });
});

describe('container hardening', () => {
  const env = validateEnv({
    AGENT_SHARED_SECRET: 's'.repeat(40),
    SHARED_PG_SUPERUSER_PASSWORD: 'p'.repeat(32),
    ...STORAGE_TEST_ENV,
  });
  const options = containerOptions(
    {
      name: 'spernix-pg-x',
      volumeName: 'spernix-pg-x-data',
      labels: { 'spernix.managed': 'true' },
      postgresVersion: '17',
      adminPassword: 'a'.repeat(43),
      cpuLimit: 1,
      memoryLimitMb: 1024,
      maxConnections: 50,
    },
    55123,
    env.DATA_NETWORK,
  );

  it('uses a pinned image, never latest', () => {
    for (const image of Object.values(POSTGRES_IMAGES)) {
      expect(image).toMatch(/^postgres:\d+\.\d+-bookworm$/);
    }
    expect(options.Image).toBe(POSTGRES_IMAGES['17']);
  });

  it('binds to loopback only and applies limits and security options', () => {
    const host = options.HostConfig!;
    expect(host.PortBindings).toEqual({ '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55123' }] });
    expect(host.NanoCpus).toBe(1e9);
    expect(host.Memory).toBe(1024 * 1024 * 1024);
    expect(host.MemorySwap).toBe(host.Memory);
    expect(host.PidsLimit).toBeGreaterThan(0);
    expect(host.RestartPolicy).toEqual({ Name: 'unless-stopped' });
    expect(host.LogConfig?.Type).toBe('json-file');
    expect(host.SecurityOpt).toContain('no-new-privileges:true');
    expect(host.CapDrop).toEqual(['ALL']);
    expect(host.CapAdd).toEqual(POSTGRES_CAPABILITIES);
    expect(host.Privileged).toBeUndefined();
    expect(host.NetworkMode).toBe('spernix-data');
  });

  it('passes settings as an argument list, never through a shell', () => {
    expect(options.Cmd?.[0]).toBe('postgres');
    expect(options.Entrypoint).toBeUndefined();
  });
});

describe('scram verifier', () => {
  it('produces the Postgres SCRAM-SHA-256 format without the password', () => {
    const verifier = scramSha256Verifier('spx_u_01', 'A'.repeat(32));
    expect(scramSha256Verifier('spx_u_01', 'A'.repeat(32))).toBe(verifier); // deterministic
    expect(scramSha256Verifier('spx_u_02', 'A'.repeat(32))).not.toBe(verifier);
    expect(verifier).toMatch(
      /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/,
    );
    expect(verifier).not.toContain('AAAA'.repeat(4));
  });
});
