export const STORAGE_OPERATIONS = ['READ', 'WRITE', 'DELETE', 'LIST'] as const;
export type StorageOperation = typeof STORAGE_OPERATIONS[number];
export const STORAGE_POLICY_RULES = ['NONE', 'OWNER_ONLY', 'AUTHENTICATED', 'ANON'] as const;
export type StoragePolicyRule = typeof STORAGE_POLICY_RULES[number];
export type StoragePolicies = Record<StorageOperation, StoragePolicyRule>;
export const defaultStoragePolicies = (): StoragePolicies => ({ READ: 'NONE', WRITE: 'NONE', DELETE: 'NONE', LIST: 'NONE' });
export interface StorageIdentity { role: 'anon' | 'authenticated' | 'service_role'; sub?: string }

/** Shared by gateway enforcement and the dashboard's test-as API. */
export function storageVerdict(input: { identity: StorageIdentity; operation: StorageOperation; rule: StoragePolicyRule; public: boolean; owner?: string | null; creating?: boolean }) {
  const { identity, operation, rule } = input;
  if (identity.role === 'service_role') return { allowed: true, reason: 'Service role bypasses bucket policies.' };
  if (input.public && operation === 'READ') return { allowed: true, reason: 'This bucket allows public reads.' };
  if (rule === 'ANON') return { allowed: true, reason: 'This operation allows any project-key role.' };
  const authenticated = identity.role === 'authenticated' && !!identity.sub;
  if (rule === 'AUTHENTICATED' && authenticated) return { allowed: true, reason: 'An authenticated user is allowed.' };
  if (rule === 'OWNER_ONLY' && authenticated && ((operation === 'WRITE' && input.creating) || input.owner === identity.sub)) return { allowed: true, reason: 'The authenticated user owns this object.' };
  return { allowed: false, reason: rule === 'OWNER_ONLY' ? 'A matching authenticated object owner is required.' : rule === 'AUTHENTICATED' ? 'An authenticated JWT with a sub is required.' : 'This operation is denied by the bucket policy.' };
}

/** Canonical object keys, never filesystem paths. Reject ambiguous separators and double decoding. */
export function validStoragePath(path: string, prefix = false): boolean {
  if (prefix && path === '') return true;
  // eslint-disable-next-line no-control-regex -- Object paths must reject control characters.
  if (!path || new TextEncoder().encode(path).length > 1024 || /[\u0000-\u001f\u007f-\u009f\\\u2044\u2215\uff0f\uff3c]/u.test(path) || /%(?:2f|5c|2e|00|25)/i.test(path)) return false;
  const normalized = path.normalize('NFKC');
  const parts = (prefix ? normalized.replace(/\/$/, '') : normalized).split('/');
  return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}
