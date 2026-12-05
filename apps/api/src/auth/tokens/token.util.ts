import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;

export interface GeneratedToken {
  /** Sent to the client (cookie or email link). Never stored or logged. */
  raw: string;
  /** SHA-256 hex digest of `raw`; the only form persisted in the database. */
  hash: string;
}

/** Hashes a raw token for storage and lookup. */
export function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

/** Creates a random 32-byte token (base64url) together with its storage hash. */
export function generateToken(): GeneratedToken {
  const raw = randomBytes(TOKEN_BYTES).toString('base64url');
  return { raw, hash: hashToken(raw) };
}
