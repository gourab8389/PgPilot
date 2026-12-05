import { randomBytes } from 'node:crypto';
import { AGENT_IDENTIFIER_PATTERN, AGENT_PASSWORD_PATTERN } from '@pg-pilot/types';

export interface InstanceCredentials {
  databaseName: string;
  roleName: string;
  password: string;
}

/**
 * Random names (never derived from user input, so nothing needs escaping) and a 192-bit
 * password in base64url (32 characters).
 */
export function generateCredentials(): InstanceCredentials {
  const suffix = randomBytes(8).toString('hex');
  const credentials = {
    databaseName: `spx_db_${suffix}`,
    roleName: `spx_u_${suffix}`,
    password: randomBytes(24).toString('base64url'),
  };
  if (
    !AGENT_IDENTIFIER_PATTERN.test(credentials.databaseName) ||
    !AGENT_IDENTIFIER_PATTERN.test(credentials.roleName) ||
    !AGENT_PASSWORD_PATTERN.test(credentials.password)
  ) {
    throw new Error('Generated credentials do not match the agent protocol');
  }
  return credentials;
}

/** A fresh strong password (192 bits, base64url) matching the agent protocol. */
export function generatePassword(): string {
  const password = randomBytes(24).toString('base64url');
  if (!AGENT_PASSWORD_PATTERN.test(password)) throw new Error('Generated password is invalid');
  return password;
}
