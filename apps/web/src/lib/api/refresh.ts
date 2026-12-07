/** localStorage key holding the epoch ms of the last successful refresh by any tab. */
export const LAST_REFRESH_KEY = 'spx-last-refresh';
const LOCK_NAME = 'spx-session-refresh';
/** A refresh by another tab this recent means our cookies are already fresh. */
export const RECENT_REFRESH_MS = 10_000;

export type RefreshOutcome = 'refreshed' | 'skipped' | 'failed';

interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface RefreshCoordinatorOptions {
  /** Calls POST /v1/auth/refresh; resolves true when the session was renewed. */
  refresh: () => Promise<boolean>;
  locks?: LockManagerLike | null;
  storage?: StorageLike | null;
  now?: () => number;
}

/**
 * Makes concurrent 401s share one refresh.
 * - Within a tab: callers arriving while a refresh is in flight await the same promise.
 * - Across tabs: the refresh runs under a Web Lock; a tab that acquires the lock after another
 *   tab refreshed in the last 10 seconds skips refreshing and simply retries (cookies are shared).
 */
export function createRefreshCoordinator(options: RefreshCoordinatorOptions) {
  const now = options.now ?? Date.now;
  let inFlight: Promise<RefreshOutcome> | null = null;

  /** Epoch ms of the last successful refresh by any tab, or null if unknown. */
  function lastRefresh(): number | null {
    try {
      const value = Number(options.storage?.getItem(LAST_REFRESH_KEY));
      return Number.isFinite(value) && value > 0 ? value : null;
    } catch {
      return null;
    }
  }

  async function refreshOnce(): Promise<RefreshOutcome> {
    const last = lastRefresh();
    if (last !== null && now() - last < RECENT_REFRESH_MS) return 'skipped';
    const ok = await options.refresh();
    if (!ok) return 'failed';
    try {
      options.storage?.setItem(LAST_REFRESH_KEY, String(now()));
    } catch {
      // Storage unavailable: other tabs will simply refresh on their own.
    }
    return 'refreshed';
  }

  return function ensureRefreshed(): Promise<RefreshOutcome> {
    inFlight ??= (
      options.locks ? options.locks.request(LOCK_NAME, refreshOnce) : refreshOnce()
    ).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}
