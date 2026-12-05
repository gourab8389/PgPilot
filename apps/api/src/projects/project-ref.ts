import { randomInt } from 'node:crypto';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;

/** Public project identifier: 20 random lowercase alphanumerics (about 103 bits). */
export function generateProjectRef(): string {
  let ref = '';
  for (let i = 0; i < 20; i++) ref += ALPHABET[randomInt(ALPHABET.length)];
  return ref;
}
