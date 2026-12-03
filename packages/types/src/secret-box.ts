import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT_VERSION = 'v1';

export interface SealedSecret {
  /** "v1.<nonce>.<tag>.<ciphertext>", each part base64url. Safe to store, never to return. */
  ciphertext: string;
  /** Identifies the key that sealed it, so rotated keys can be told apart. */
  keyId: string;
}

/** Thrown when a secret cannot be opened. Never carries key, plaintext or ciphertext. */
export class SecretDecryptionError extends Error {
  constructor(reason: string) {
    super(`Secret could not be decrypted: ${reason}`);
    this.name = 'SecretDecryptionError';
  }
}

/**
 * AES-256-GCM encryption for secrets at rest (random 12-byte nonce per secret, 16-byte auth
 * tag). An optional context (for example the project id) is bound as additional authenticated
 * data, so a ciphertext copied to another row fails to decrypt.
 */
export class SecretBox {
  readonly keyId: string;
  readonly #key: Buffer;

  constructor(base64Key: string) {
    const key = Buffer.from(base64Key, 'base64');
    if (key.length !== 32) throw new Error('Encryption key must be exactly 32 bytes');
    this.#key = key;
    this.keyId = `k-${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
  }

  seal(plaintext: string, context = ''): SealedSecret {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.#key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const parts = [nonce, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url'));
    return { ciphertext: [FORMAT_VERSION, ...parts].join('.'), keyId: this.keyId };
  }

  open(sealed: SealedSecret, context = ''): string {
    if (sealed.keyId !== this.keyId) throw new SecretDecryptionError('unknown key id');

    const [version, nonce, tag, encrypted, ...rest] = sealed.ciphertext.split('.');
    if (version !== FORMAT_VERSION || !nonce || !tag || encrypted === undefined || rest.length) {
      throw new SecretDecryptionError('malformed ciphertext');
    }
    const nonceBytes = Buffer.from(nonce, 'base64url');
    const tagBytes = Buffer.from(tag, 'base64url');
    if (nonceBytes.length !== NONCE_BYTES || tagBytes.length !== TAG_BYTES) {
      throw new SecretDecryptionError('malformed ciphertext');
    }

    try {
      const decipher = createDecipheriv(ALGORITHM, this.#key, nonceBytes, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(tagBytes);
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(encrypted, 'base64url')),
        decipher.final(),
      ]);
      return plaintext.toString('utf8');
    } catch {
      throw new SecretDecryptionError('authentication failed');
    }
  }
}
