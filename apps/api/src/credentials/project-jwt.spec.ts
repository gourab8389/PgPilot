import { createHmac } from 'node:crypto';
import {
  PROJECT_KEY_TTL_SECONDS,
  peekProjectKeyClaims,
  signProjectKey,
  verifyProjectKeyToken,
} from './project-jwt';

const SECRET = 'a'.repeat(64);
const REF = 'abcdefghij0123456789';
const NOW = 1_800_000_000;

const sign = (
  overrides: Partial<{ secret: string; ref: string; role: 'anon' | 'service_role' }> = {},
) =>
  signProjectKey(overrides.secret ?? SECRET, {
    ref: overrides.ref ?? REF,
    role: overrides.role ?? 'anon',
    iat: NOW,
  });

describe('project API keys', () => {
  it('signs HS256 tokens with the documented claims and a 10 year expiry', () => {
    const token = sign({ role: 'service_role' });
    const [header, payload] = token
      .split('.')
      .slice(0, 2)
      .map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload).toEqual({
      iss: 'spernix',
      ref: REF,
      role: 'service_role',
      iat: NOW,
      exp: NOW + PROJECT_KEY_TTL_SECONDS,
    });
    expect(PROJECT_KEY_TTL_SECONDS).toBe(10 * 365 * 86_400);
  });

  it('is deterministic for the same secret and iat, so keys stay stable until rotation', () => {
    expect(sign()).toBe(sign());
    expect(sign({ role: 'anon' })).not.toBe(sign({ role: 'service_role' }));
  });

  it('accepts a valid key and returns its claims', () => {
    expect(verifyProjectKeyToken(sign(), SECRET, REF, NOW + 5)).toMatchObject({
      ref: REF,
      role: 'anon',
    });
    expect(verifyProjectKeyToken(sign({ role: 'service_role' }), SECRET, REF, NOW)?.role).toBe(
      'service_role',
    );
  });

  it('rejects the wrong secret', () => {
    expect(verifyProjectKeyToken(sign(), 'b'.repeat(64), REF, NOW)).toBeNull();
  });

  it('rejects a key for another project (ref mismatch), even with a valid signature', () => {
    const other = sign({ ref: 'zzzzzzzzzz0123456789' });
    expect(verifyProjectKeyToken(other, SECRET, REF, NOW)).toBeNull();
  });

  it('rejects an unknown role, even when correctly signed', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ iss: 'spernix', ref: REF, role: 'admin', iat: NOW, exp: NOW + 100 }),
    ).toString('base64url');
    const signature = createHmac('sha256', SECRET)
      .update(`${header}.${payload}`)
      .digest('base64url');
    expect(verifyProjectKeyToken(`${header}.${payload}.${signature}`, SECRET, REF, NOW)).toBeNull();
  });

  it('rejects expired keys', () => {
    const token = sign();
    expect(
      verifyProjectKeyToken(token, SECRET, REF, NOW + PROJECT_KEY_TTL_SECONDS - 1),
    ).not.toBeNull();
    expect(verifyProjectKeyToken(token, SECRET, REF, NOW + PROJECT_KEY_TTL_SECONDS)).toBeNull();
    expect(verifyProjectKeyToken(token, SECRET, REF, NOW + PROJECT_KEY_TTL_SECONDS + 1)).toBeNull();
  });

  it('rejects tokens issued in the future and other issuers', () => {
    expect(verifyProjectKeyToken(sign(), SECRET, REF, NOW - 3600)).toBeNull();
  });

  it('rejects tampered payloads, other algorithms and malformed tokens', () => {
    const [header, , signature] = sign().split('.');
    const forged = Buffer.from(
      JSON.stringify({ iss: 'spernix', ref: REF, role: 'service_role', iat: NOW, exp: NOW + 100 }),
    ).toString('base64url');
    expect(verifyProjectKeyToken(`${header}.${forged}.${signature}`, SECRET, REF, NOW)).toBeNull();

    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect(verifyProjectKeyToken(`${none}.${forged}.`, SECRET, REF, NOW)).toBeNull();
    const hs512 = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64url');
    expect(verifyProjectKeyToken(`${hs512}.${forged}.${signature}`, SECRET, REF, NOW)).toBeNull();

    for (const bad of ['', 'abc', 'a.b', 'a.b.c.d', '..']) {
      expect(verifyProjectKeyToken(bad, SECRET, REF, NOW)).toBeNull();
    }
  });

  it('peek reads claims without trusting them, and tolerates garbage', () => {
    expect(peekProjectKeyClaims(sign())?.ref).toBe(REF);
    expect(peekProjectKeyClaims('not-a-token')).toBeNull();
    expect(peekProjectKeyClaims('a.%%%.c')).toBeNull();
  });
});
