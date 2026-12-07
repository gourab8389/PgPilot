export const DEFAULT_RETURN_TO = '/dashboard';

const PLACEHOLDER_ORIGIN = 'http://spernix.invalid';

/**
 * Returns `value` only if it is a safe same-origin relative path, else `fallback`.
 * Prevents open redirects: rejects absolute URLs ("https://x", "javascript:"),
 * protocol-relative URLs ("//evil.com"), backslash tricks ("/\evil.com", which browsers treat
 * as "//evil.com") and control/whitespace characters that browsers strip from URLs.
 */
export function sanitizeReturnTo(value: unknown, fallback: string = DEFAULT_RETURN_TO): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  if (value.includes('\\')) return fallback;
  // eslint-disable-next-line no-control-regex -- deliberately matching control characters
  if (/[\u0000-\u001f\u007f\s]/.test(value)) return fallback;

  try {
    const url = new URL(value, PLACEHOLDER_ORIGIN);
    if (url.origin !== PLACEHOLDER_ORIGIN) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

/** Builds /login?returnTo=... (or another auth page) for the given current path. */
export function withReturnTo(page: string, returnTo: string): string {
  const safe = sanitizeReturnTo(returnTo, '');
  return safe ? `${page}?returnTo=${encodeURIComponent(safe)}` : page;
}
