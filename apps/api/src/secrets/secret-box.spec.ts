import { randomBytes } from 'node:crypto';
import { SecretBox, SecretDecryptionError } from './secret-box';

const key = () => randomBytes(32).toString('base64');

describe('SecretBox', () => {
  const box = new SecretBox(key());

  it('round-trips a secret and uses a fresh nonce every time', () => {
    const first = box.seal('correct horse battery staple', 'project-1');
    const second = box.seal('correct horse battery staple', 'project-1');

    expect(box.open(first, 'project-1')).toBe('correct horse battery staple');
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.ciphertext).not.toContain('horse');
    expect(first.keyId).toBe(box.keyId);
  });

  it('detects tampering with the ciphertext, tag or nonce', () => {
    const sealed = box.seal('secret', 'project-1');
    const parts = sealed.ciphertext.split('.');

    for (const index of [1, 2, 3]) {
      const bytes = Buffer.from(parts[index]!, 'base64url');
      bytes[0] = bytes[0]! ^ 0x01;
      const tampered = [...parts];
      tampered[index] = bytes.toString('base64url');
      expect(() => box.open({ ...sealed, ciphertext: tampered.join('.') }, 'project-1')).toThrow(
        SecretDecryptionError,
      );
    }
  });

  it('rejects a ciphertext moved to another context', () => {
    const sealed = box.seal('secret', 'project-1');

    expect(() => box.open(sealed, 'project-2')).toThrow(SecretDecryptionError);
  });

  it('rejects the wrong key, even when the key id is forged', () => {
    const sealed = box.seal('secret');
    const other = new SecretBox(key());

    expect(() => other.open(sealed)).toThrow(/unknown key id/);
    expect(() => other.open({ ...sealed, keyId: other.keyId })).toThrow(/authentication failed/);
  });

  it('rejects malformed input and never echoes it in the error', () => {
    for (const ciphertext of ['', 'v1.a.b', 'v2.a.b.c', 'v1.a.b.c.d']) {
      expect(() => box.open({ ciphertext, keyId: box.keyId })).toThrow(SecretDecryptionError);
    }
    const sealed = box.seal('secret');
    try {
      box.open({ ...sealed, ciphertext: `${sealed.ciphertext}x` });
    } catch (error) {
      expect((error as Error).message).not.toContain(sealed.ciphertext);
    }
  });

  it('refuses keys that are not 32 bytes', () => {
    expect(() => new SecretBox(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
