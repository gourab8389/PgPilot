import { SpernixError } from './errors';
import type { FetchLike } from './result';

/** Origin plus path without a trailing slash: `http://localhost:4200/p/<ref>` keeps its `/p/<ref>`. */
export function normalizeUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SpernixError('invalid_url', `"${url}" is not a valid project URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SpernixError('invalid_url', 'The project URL must start with http:// or https://');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

export function resolveFetch(custom?: FetchLike): FetchLike {
  if (custom) return custom;
  if (typeof globalThis.fetch !== 'function') {
    throw new SpernixError('no_fetch', 'No fetch available. Pass one in the options: createClient(url, key, { fetch }).');
  }
  return (input, init) => globalThis.fetch(input, init);
}
