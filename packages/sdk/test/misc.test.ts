import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src';
import { generateTypes, fetchOpenApi } from '../src/gen-types';
import { resetKeyWarning, roleOfKey, warnIfServiceKeyInBrowser } from '../src/key-warning';
import { createDataClient } from '../src/postgrest';
import { VERSION } from '../src/version';
import { json, KEY, mockFetch, URL_BASE } from './helpers';

const jwt = (claims: Record<string, unknown>) =>
  `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

describe('version', () => {
  it('matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(VERSION).toBe(pkg.version);
  });
});

describe('service_role key in a browser', () => {
  afterEach(() => {
    resetKeyWarning();
    vi.restoreAllMocks();
  });

  it('reads the role claim without verifying', () => {
    expect(roleOfKey(jwt({ role: 'service_role' }))).toBe('service_role');
    expect(roleOfKey(jwt({ role: 'anon' }))).toBe('anon');
    expect(roleOfKey('garbage')).toBeNull();
    expect(roleOfKey(jwt({}))).toBeNull();
  });

  it('warns once, in a browser, for a service_role key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = jwt({ role: 'service_role' });
    warnIfServiceKeyInBrowser(service, false, () => true);
    warnIfServiceKeyInBrowser(service, false, () => true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('service_role');
    expect(warn.mock.calls[0]![0]).not.toContain(service);
  });

  it('stays quiet for the anon key, on a server, and when silenced', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    warnIfServiceKeyInBrowser(jwt({ role: 'anon' }), false, () => true);
    warnIfServiceKeyInBrowser(jwt({ role: 'service_role' }), false, () => false);
    warnIfServiceKeyInBrowser(jwt({ role: 'service_role' }), true, () => true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('createClient detects a browser through window and document', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const g = globalThis as Record<string, unknown>;
    g.window = {};
    g.document = {};
    try {
      createClient(URL_BASE, jwt({ role: 'service_role' }), { fetch: mockFetch(json([])).fetch });
      expect(warn).toHaveBeenCalledTimes(1);
      resetKeyWarning();
      createClient(URL_BASE, jwt({ role: 'service_role' }), {
        fetch: mockFetch(json([])).fetch,
        suppressBrowserKeyWarning: true,
      });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      delete g.window;
      delete g.document;
    }
  });
});

describe('runtimes', () => {
  it('uses only the injected fetch (nothing global is called)', async () => {
    const globalFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('global fetch must not be used'));
    const mock = mockFetch(json([{ id: 1 }]));
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch });
    expect((await client.from('t').select()).data).toEqual([{ id: 1 }]);
    expect(globalFetch).not.toHaveBeenCalled();
    globalFetch.mockRestore();
  });

  it('falls back to the global fetch, and explains when there is none', async () => {
    const original = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json([]));
    await createClient(URL_BASE, KEY).from('t').select();
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    (globalThis as { fetch?: unknown }).fetch = undefined;
    try {
      expect(() => createClient(URL_BASE, KEY)).toThrowError(/No fetch available/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('createDataClient (the core entry) has from/rpc/auth and nothing else', () => {
    const client = createDataClient(URL_BASE, KEY, { fetch: mockFetch(json([])).fetch });
    expect(typeof client.from).toBe('function');
    expect(typeof client.rpc).toBe('function');
    expect(client.auth).toBeDefined();
    expect('storage' in client).toBe(false);
    expect('channel' in client).toBe(false);
  });

  it('client options: extra headers are sent, call headers cannot be overridden by them', async () => {
    const mock = mockFetch(json([]));
    const client = createClient(URL_BASE, KEY, {
      fetch: mock.fetch,
      headers: { 'x-app': 'demo', apikey: 'ignored' },
    });
    await client.from('t').select();
    expect(mock.calls[0]!.headers['x-app']).toBe('demo');
    expect(mock.calls[0]!.headers.apikey).toBe(KEY);
  });
});

describe('storage', () => {
  it('honours safe retries, client version, aborts and throwOnError with project credentials', async () => {
    const mock = mockFetch(new TypeError('network reset'), new Response('file'));
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry: { baseDelayMs: 0 } });
    expect((await client.storage.from('b').download('a')).error).toBeNull();
    expect(mock.calls).toHaveLength(2);
    expect(mock.calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(mock.calls[0]!.headers['x-spernix-client']).toBe(`spernix-js/${VERSION}`);
    const controller = new AbortController();
    controller.abort();
    expect(
      (await client.storage.from('b').download('a', { signal: controller.signal })).error?.code,
    ).toBe('aborted');
    const throwing = createClient(URL_BASE, KEY, {
      throwOnError: true,
      fetch: mockFetch(json({ message: 'missing' }, { status: 404 })).fetch,
    });
    await expect(throwing.storage.from('b').download('a')).rejects.toMatchObject({ status: 404 });
    await expect(throwing.storage.from('b').upload('a', new Blob(['x']))).rejects.toMatchObject({ status: 404 });
  });
  it('builds public urls with every path segment encoded', () => {
    const client = createClient('http://localhost:4200/p/abcdefghijklmnopqrst', KEY, {
      fetch: mockFetch(json([])).fetch,
    });
    expect(client.storage.from('avatars').getPublicUrl('users/jo hn/é 1.png').data.publicUrl).toBe(
      'http://localhost:4200/p/abcdefghijklmnopqrst/storage/v1/object/public/avatars/users/jo%20hn/%C3%A9%201.png',
    );
    expect(client.storage.from('my bucket').getPublicUrl('a/b#c?.png').data.publicUrl).toBe(
      'http://localhost:4200/p/abcdefghijklmnopqrst/storage/v1/object/public/my%20bucket/a/b%23c%3F.png',
    );
  });

  it('downloads a public object and maps a 404', async () => {
    const mock = mockFetch(
      new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } }),
      json({ message: 'Not found' }, { status: 404 }),
    );
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch });
    const ok = await client.storage.from('b').download('a.txt');
    expect(await ok.data!.text()).toBe('hello');
    expect(mock.calls[0]!.url).toBe(`${URL_BASE}/storage/v1/object/b/a.txt`);
    // Downloads use project-key authenticated routes.
    expect(mock.calls[0]!.headers.apikey).toBe(KEY);
    const missing = await client.storage.from('b').download('nope.txt');
    expect(missing.error).toMatchObject({ code: 'not_found', status: 404 });
  });

  it('routes storage methods with binary bodies and current user JWTs', async () => {
    const mock=mockFetch(...Array.from({length:8},()=>json({path:'a',signedUrl:'/storage/v1/signed/b/a?token=sample',expiresIn:60})));
    const client=createClient(URL_BASE,KEY,{fetch:mock.fetch});client.auth.setSession('user-jwt');const bucket=client.storage.from('b');
    for(const result of await Promise.all([bucket.upload('a',new Blob(['x'])),bucket.list(),bucket.remove(['a']),bucket.move('a','b'),bucket.copy('a','b'),bucket.createSignedUrl('a',60),bucket.createSignedUploadUrl('a',{size:1}),bucket.getBucket()])) expect(result.error).toBeNull();
    expect(mock.calls).toHaveLength(8);expect(mock.calls.every(c=>c.headers.authorization==='Bearer user-jwt')).toBe(true);
    expect(mock.calls[0]!.body).toBeInstanceOf(Blob);
  });

});

describe('type generation', () => {
  const spec = {
    definitions: {
      notes: {
        required: ['id', 'body'],
        properties: {
          id: { type: 'integer', format: 'integer' },
          body: { type: 'string', format: 'text' },
          is_public: { type: 'boolean', format: 'boolean', default: false },
          meta: { type: 'object', format: 'jsonb' },
          tags: { type: 'array', format: 'text[]', items: { type: 'string', format: 'text' } },
          status: { type: 'string', format: 'public.status', enum: ['open', 'done'] },
          price: { type: 'number', format: 'numeric' },
          'weird col': { type: 'string', format: 'text' },
        },
      },
    },
    paths: {
      '/notes': {},
      '/rpc/add': {
        post: {
          parameters: [
            {
              in: 'body',
              schema: {
                required: ['a'],
                properties: { a: { type: 'integer' }, b: { type: 'integer' } },
              },
            },
          ],
        },
      },
      '/rpc/ping': { post: { parameters: [{ in: 'body', schema: {} }] } },
    },
  };

  it('writes Row, Insert and Update with the right optionality', () => {
    const text = generateTypes(spec);
    expect(text).toContain('export type Database = {');
    expect(text).toMatch(
      /Row: \{[^}]*id: number;[^}]*body: string;[^}]*is_public: boolean \| null;/s,
    );
    expect(text).toMatch(/Insert: \{[^}]*id: number;[^}]*is_public\?: boolean \| null;/s);
    expect(text).toMatch(/Update: \{[^}]*id\?: number;/s);
    expect(text).toContain('meta: Json | null');
    expect(text).toContain('tags: string[] | null;');
    expect(text).toContain('status: "open" | "done" | null');
    expect(text).toContain('price: number | null');
    expect(text).toContain('"weird col": string | null');
    expect(text).toMatch(
      /add: \{\s*Args: \{\s*a: number;\s*b\?: number;\s*\};\s*Returns: unknown;/s,
    );
    expect(text).toMatch(/ping: \{\s*Args: Record<string, never>;/s);
  });

  it('fetches the OpenAPI document with the service key and the openapi accept header', async () => {
    const mock = mockFetch(json(spec, { headers: { 'content-type': 'application/openapi+json' } }));
    const result = await fetchOpenApi(URL_BASE, 'service.key.value', {
      fetch: mock.fetch,
      schema: 'tenant',
    });
    expect(result.definitions).toBeDefined();
    expect(mock.calls[0]!.url).toBe(`${URL_BASE}/rest/v1/`);
    expect(mock.calls[0]!.headers).toMatchObject({
      accept: 'application/openapi+json',
      'accept-profile': 'tenant',
      apikey: 'service.key.value',
    });
  });

  it('explains a wrong answer', async () => {
    const mock = mockFetch(json({ message: 'no' }));
    await expect(fetchOpenApi(URL_BASE, 'k', { fetch: mock.fetch })).rejects.toMatchObject({
      code: 'invalid_response',
    });
    const denied = mockFetch(json({ message: 'Invalid or missing API key' }, { status: 401 }));
    await expect(fetchOpenApi(URL_BASE, 'k', { fetch: denied.fetch })).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });
});
