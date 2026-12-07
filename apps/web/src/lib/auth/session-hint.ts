/**
 * The API sets a non-httpOnly `spx_s=1` cookie alongside the real (httpOnly) session cookies.
 * It only tells the UI that a session probably exists; it grants nothing and the API never
 * trusts it. Cookies have no change event, so code that changes the session calls
 * notifySessionHintChanged().
 */
export const SESSION_HINT_COOKIE = 'spx_s';

const listeners = new Set<() => void>();

export function hasSessionHint(cookieHeader?: string): boolean {
  const cookies = cookieHeader ?? (typeof document === 'undefined' ? '' : document.cookie);
  return cookies.split(/;\s*/).some((cookie) => cookie === `${SESSION_HINT_COOKIE}=1`);
}

export function subscribeSessionHint(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifySessionHintChanged(): void {
  for (const listener of listeners) listener();
}
