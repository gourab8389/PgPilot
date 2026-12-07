import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRefreshCoordinator, LAST_REFRESH_KEY, RECENT_REFRESH_MS } from './refresh';

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

/** A lock manager that serializes callbacks, like navigator.locks with one lock name. */
function fakeLocks() {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    calls: 0,
    request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
      this.calls++;
      const run = queue.then(callback);
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

function deferred() {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((r) => (resolve = r));
  return { promise, resolve };
}

describe('createRefreshCoordinator', () => {
  it('shares one refresh between concurrent callers in the same tab', async () => {
    const pending = deferred();
    const refresh = vi.fn(() => pending.promise);
    const ensureRefreshed = createRefreshCoordinator({ refresh, storage: new MemoryStorage() });

    const calls = Array.from({ length: 5 }, () => ensureRefreshed());
    pending.resolve(true);

    expect(await Promise.all(calls)).toEqual(Array(5).fill('refreshed'));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('runs the refresh under a Web Lock and records when it happened', async () => {
    const storage = new MemoryStorage();
    const locks = fakeLocks();
    const ensureRefreshed = createRefreshCoordinator({
      refresh: async () => true,
      locks,
      storage,
      now: () => 1_000_000,
    });

    await ensureRefreshed();

    expect(locks.calls).toBe(1);
    expect(storage.getItem(LAST_REFRESH_KEY)).toBe('1000000');
  });

  it('skips refreshing when another tab refreshed in the last 10 seconds', async () => {
    const storage = new MemoryStorage();
    storage.setItem(LAST_REFRESH_KEY, String(1_000_000 - RECENT_REFRESH_MS + 1));
    const refresh = vi.fn(async () => true);
    const ensureRefreshed = createRefreshCoordinator({
      refresh,
      locks: fakeLocks(),
      storage,
      now: () => 1_000_000,
    });

    expect(await ensureRefreshed()).toBe('skipped');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes again once the other tab refresh is older than 10 seconds', async () => {
    const storage = new MemoryStorage();
    storage.setItem(LAST_REFRESH_KEY, String(1_000_000 - RECENT_REFRESH_MS));
    const refresh = vi.fn(async () => true);
    const ensureRefreshed = createRefreshCoordinator({ refresh, storage, now: () => 1_000_000 });

    expect(await ensureRefreshed()).toBe('refreshed');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('reports failure and does not record a timestamp', async () => {
    const storage = new MemoryStorage();
    const ensureRefreshed = createRefreshCoordinator({ refresh: async () => false, storage });

    expect(await ensureRefreshed()).toBe('failed');
    expect(storage.getItem(LAST_REFRESH_KEY)).toBeNull();
  });

  it('allows a new refresh after the previous one settled', async () => {
    let clock = 0;
    const refresh = vi.fn(async () => true);
    const ensureRefreshed = createRefreshCoordinator({
      refresh,
      storage: new MemoryStorage(),
      now: () => clock,
    });

    await ensureRefreshed();
    clock += RECENT_REFRESH_MS + 1;
    await ensureRefreshed();

    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

describe('apiRequest refresh on 401', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('refreshes once for concurrent 401s and retries each request once', async () => {
    let sessionValid = false;
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/auth/refresh') {
        refreshCalls++;
        await new Promise((resolve) => setTimeout(resolve, 20));
        sessionValid = true;
        return new Response(null, { status: 204 });
      }
      return sessionValid
        ? Response.json({ path: url.pathname })
        : Response.json(
            { statusCode: 401, error: 'Unauthorized', message: 'Expired' },
            { status: 401 },
          );
    });
    vi.stubGlobal('fetch', fetchMock);
    const { apiRequest } = await import('./client');

    const results = await Promise.all([
      apiRequest('/v1/orgs'),
      apiRequest('/v1/auth/me'),
      apiRequest('/v1/orgs/acme'),
    ]);

    expect(refreshCalls).toBe(1);
    expect(results).toEqual([
      { path: '/v1/orgs' },
      { path: '/v1/auth/me' },
      { path: '/v1/orgs/acme' },
    ]);
    // 3 initial 401s + 1 refresh + 3 retries.
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('does not refresh for auth-flow endpoints such as login', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        { statusCode: 401, error: 'Unauthorized', message: 'Invalid email or password' },
        { status: 401 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { apiRequest } = await import('./client');

    await expect(
      apiRequest('/v1/auth/login', { method: 'POST', body: { email: 'a@b.c', password: 'x' } }),
    ).rejects.toMatchObject({ status: 401, message: 'Invalid email or password' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('calls the session-expired handler when the refresh fails', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        { statusCode: 401, error: 'Unauthorized', message: 'Expired' },
        { status: 401 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { apiRequest, setSessionExpiredHandler } = await import('./client');
    const onExpired = vi.fn();
    setSessionExpiredHandler(onExpired);

    await expect(apiRequest('/v1/orgs')).rejects.toMatchObject({ status: 401 });
    expect(onExpired).toHaveBeenCalledTimes(1);

    // Public pages opt out of the redirect and just get the error.
    await expect(apiRequest('/v1/orgs', { onUnauthenticated: 'throw' })).rejects.toMatchObject({
      status: 401,
    });
    expect(onExpired).toHaveBeenCalledTimes(1);
  });
});
