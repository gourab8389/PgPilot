import { createHash } from 'node:crypto';
import { generateToken, hashToken } from './token.util';

describe('token util', () => {
  it('generates 32 random bytes encoded as base64url', () => {
    const { raw } = generateToken();

    expect(raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(raw, 'base64url')).toHaveLength(32);
  });

  it('returns the SHA-256 hex digest of the raw token as its hash', () => {
    const { raw, hash } = generateToken();

    expect(hash).toBe(createHash('sha256').update(raw).digest('hex'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(raw);
  });

  it('hashes deterministically', () => {
    expect(hashToken('abc')).toBe(hashToken('abc'));
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('never repeats tokens', () => {
    const raws = new Set(Array.from({ length: 1000 }, () => generateToken().raw));
    expect(raws.size).toBe(1000);
  });
});
