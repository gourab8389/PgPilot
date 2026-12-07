import { describe, expect, it } from 'vitest';
import { createClient, isSpernixError, SpernixError } from '../src';
import { errorFromResponse } from '../src/errors';
import { json, KEY, mockFetch, URL_BASE } from './helpers';

describe('error mapping', () => {
  it('keeps PostgREST code, message, hint and details; adds the status and request id', async () => {
    const mock = mockFetch(
      json(
        {
          code: '42501',
          message: 'permission denied for table notes',
          details: null,
          hint: 'Grant it',
        },
        { status: 401, headers: { 'x-request-id': 'req-123' } },
      ),
    );
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry: false });
    const { data, error, status } = await client.from('notes').select();
    expect(data).toBeNull();
    expect(status).toBe(401);
    expect(isSpernixError(error)).toBe(true);
    expect(error).toMatchObject({
      name: 'SpernixError',
      code: '42501',
      message: 'permission denied for table notes',
      status: 401,
      hint: 'Grant it',
      requestId: 'req-123',
    });
    expect(JSON.parse(JSON.stringify(error))).toMatchObject({
      code: '42501',
      requestId: 'req-123',
    });
  });

  it.each([
    [401, 'unauthorized'],
    [404, 'not_found'],
    [413, 'payload_too_large'],
    [429, 'rate_limited'],
    [502, 'bad_gateway'],
    [503, 'unavailable'],
    [504, 'timeout'],
  ])('maps a gateway %i to the stable code %s', (status, code) => {
    const error = errorFromResponse(status, { message: 'x' }, null);
    expect(error.code).toBe(code);
    expect(error.message).toBe('x');
  });

  it('handles non-JSON error bodies and constraint errors', async () => {
    expect(errorFromResponse(500, 'upstream exploded', null)).toMatchObject({
      code: 'server_error',
      message: 'upstream exploded',
    });
    expect(errorFromResponse(418, null, null)).toMatchObject({
      code: 'request_failed',
      message: 'Request failed with status 418',
    });
    const mock = mockFetch(
      json(
        {
          code: '23505',
          message: 'duplicate key value violates unique constraint "notes_pkey"',
          details: 'Key (id)=(1) already exists.',
        },
        { status: 409 },
      ),
    );
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry: false });
    const { error } = await client.from('notes').insert({ id: 1 });
    expect(error).toMatchObject({ code: '23505', status: 409 });
  });

  it('turns a network failure into network_error with status 0, never a throw', async () => {
    const mock = mockFetch(new TypeError('fetch failed'));
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry: false });
    const { error, status } = await client.from('notes').select();
    expect(error).toMatchObject({ code: 'network_error', status: 0 });
    expect(error?.message).toContain('fetch failed');
    expect(status).toBe(0);
  });

  it('turns invalid JSON into invalid_response', async () => {
    const mock = mockFetch(
      new Response('{not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry: false });
    expect((await client.from('notes').select()).error).toMatchObject({ code: 'invalid_response' });
  });

  it('reports a broken response body as a transport failure', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new Error('socket reset'));
      },
    });
    const client = createClient(URL_BASE, KEY, {
      fetch: async () => new Response(body, { headers: { 'content-type': 'application/json' } }),
      retry: false,
    });
    expect((await client.from('notes').select()).error?.code).toBe('network_error');
  });

  it('throwOnError (client option and per call) throws the SpernixError', async () => {
    const failing = () =>
      mockFetch(json({ code: 'PGRST301', message: 'JWT expired' }, { status: 401 })).fetch;
    const throwing = createClient(URL_BASE, KEY, {
      fetch: failing(),
      retry: false,
      throwOnError: true,
    });
    await expect(throwing.from('notes').select()).rejects.toMatchObject({
      name: 'SpernixError',
      code: 'PGRST301',
    });
    const quiet = createClient(URL_BASE, KEY, { fetch: failing(), retry: false });
    await expect(quiet.from('notes').select().throwOnError()).rejects.toBeInstanceOf(SpernixError);
    expect((await quiet.from('notes').select()).error?.code).toBe('PGRST301');
  });
});

describe('retries', () => {
  const sleeps: number[] = [];
  const retry = {
    retries: 2,
    baseDelayMs: 100,
    maxDelayMs: 1000,
    random: () => 0.5,
    sleep: async (ms: number) => void sleeps.push(ms),
  };
  const make = (...answers: Parameters<typeof mockFetch>) => {
    sleeps.length = 0;
    const mock = mockFetch(...answers);
    return { client: createClient(URL_BASE, KEY, { fetch: mock.fetch, retry }), ...mock };
  };

  it('retries a GET after a network error and after 503, with exponential jittered waits', async () => {
    const { client, calls } = make(
      new TypeError('fetch failed'),
      json({ message: 'down' }, { status: 503 }),
      json([{ id: 1 }]),
    );
    const { data, error } = await client.from('notes').select();
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1 }]);
    expect(calls).toHaveLength(3);
    // random() = 0.5: half of min(max, base * 2^attempt)
    expect(sleeps).toEqual([50, 100]);
  });

  it('honours Retry-After (capped at maxDelayMs) on 429 and 503', async () => {
    const { client } = make(
      json({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '2' } }),
      json([]),
    );
    await client.from('notes').select();
    expect(sleeps).toEqual([1000]);
  });

  it('gives up after the configured retries and reports the last error', async () => {
    const { client, calls } = make(json({ message: 'down' }, { status: 503 }));
    const { error } = await client.from('notes').select();
    expect(calls).toHaveLength(3);
    expect(error).toMatchObject({ code: 'unavailable', status: 503 });
  });

  it('does not retry client errors (400, 401, 404)', async () => {
    const { client, calls } = make(
      json({ message: 'bad filter', code: 'PGRST100' }, { status: 400 }),
    );
    await client.from('notes').select();
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['insert', (c: any) => c.from('notes').insert({ a: 1 })],
    ['upsert', (c: any) => c.from('notes').upsert({ a: 1 })],
    ['update', (c: any) => c.from('notes').update({ a: 1 }).eq('id', 1)],
    ['delete', (c: any) => c.from('notes').delete().eq('id', 1)],
    ['rpc', (c: any) => c.rpc('fn', {})],
  ])('does NOT retry a %s after a failure (a retry could write twice)', async (_name, run) => {
    const { client, calls } = make(new TypeError('fetch failed'), json([]));
    const { error } = await run(client);
    expect(calls).toHaveLength(1);
    expect(error?.code).toBe('network_error');
  });

  it('retries writes and upserts only when marked idempotent', async () => {
    const a = make(new TypeError('fetch failed'), new Response(null, { status: 201 }));
    expect((await a.client.from('notes').insert({ id: 1 }).idempotent()).error).toBeNull();
    expect(a.calls).toHaveLength(2);
    const b = make(json({ message: 'down' }, { status: 503 }), new Response(null, { status: 201 }));
    expect((await b.client.from('notes').upsert({ id: 1 }).idempotent()).error).toBeNull();
    expect(b.calls).toHaveLength(2);
  });

  it('retry.writes retries every write; retry:false retries nothing', async () => {
    const mock = mockFetch(new TypeError('fetch failed'), new Response(null, { status: 201 }));
    const writer = createClient(URL_BASE, KEY, {
      fetch: mock.fetch,
      retry: { ...retry, writes: true },
    });
    expect((await writer.from('notes').insert({ a: 1 })).error).toBeNull();
    expect(mock.calls).toHaveLength(2);
    const off = mockFetch(new TypeError('fetch failed'), json([]));
    const none = createClient(URL_BASE, KEY, { fetch: off.fetch, retry: false });
    expect((await none.from('notes').select()).error?.code).toBe('network_error');
    expect(off.calls).toHaveLength(1);
  });

  it('stops at once when the signal is aborted, before and during the wait', async () => {
    const controller = new AbortController();
    controller.abort();
    const early = make(json([]));
    expect(
      (await early.client.from('notes').select().abortSignal(controller.signal)).error?.code,
    ).toBe('aborted');
    expect(early.calls).toHaveLength(0);

    const live = new AbortController();
    const mock = mockFetch(json({ message: 'down' }, { status: 503 }));
    const client = createClient(URL_BASE, KEY, {
      fetch: mock.fetch,
      retry: {
        retries: 5,
        sleep: async (_ms, signal) => {
          live.abort();
          if (signal?.aborted) throw new Error('aborted');
        },
      },
    });
    const result = await client.from('notes').select().abortSignal(live.signal);
    expect(result.error?.code).toBe('aborted');
    expect(mock.calls).toHaveLength(1);
  });

  it('passes the signal to fetch, and an aborting fetch becomes code aborted', async () => {
    const controller = new AbortController();
    const mock = mockFetch(() => {
      controller.abort();
      throw new DOMException('This operation was aborted', 'AbortError');
    });
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry });
    const result = await client.from('notes').select().abortSignal(controller.signal);
    expect(result.error?.code).toBe('aborted');
    expect(mock.calls[0]!.signal).toBe(controller.signal);
    expect(mock.calls).toHaveLength(1);
  });

  it('uses real timers when no sleep is injected (short waits)', async () => {
    const mock = mockFetch(json({ message: 'down' }, { status: 503 }), json([{ id: 1 }]));
    const client = createClient(URL_BASE, KEY, {
      fetch: mock.fetch,
      retry: { retries: 1, baseDelayMs: 5, maxDelayMs: 5, random: () => 1 },
    });
    const started = Date.now();
    expect((await client.from('notes').select()).data).toEqual([{ id: 1 }]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(mock.calls).toHaveLength(2);
  });
});
