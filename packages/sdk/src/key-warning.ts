let warned = false;

/** Reads the `role` claim of a JWT without verifying it (the server verifies). */
export function roleOfKey(key: string): string | null {
  try {
    const payload = key.split('.')[1];
    if (!payload) return null;
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const claims = JSON.parse(json) as { role?: unknown };
    return typeof claims.role === 'string' ? claims.role : null;
  } catch {
    return null;
  }
}

const inBrowser = () =>
  typeof window !== 'undefined' && typeof (globalThis as { document?: unknown }).document !== 'undefined';

/** One console warning per page load when a service_role key is used where anyone can read it. */
export function warnIfServiceKeyInBrowser(key: string, silenced = false, browser: () => boolean = inBrowser): void {
  if (warned || silenced || !browser()) return;
  if (roleOfKey(key) !== 'service_role') return;
  warned = true;
  console.warn(
    '[spernix] A service_role key is being used in a browser. It bypasses row level security and anyone who opens the page can read it. Use the anon key here and keep the service_role key on a server.',
  );
}

/** Test helper. */
export function resetKeyWarning(): void {
  warned = false;
}
