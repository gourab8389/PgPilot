import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { REALTIME_LIMITS } from '@pg-pilot/types';
import { signHs256, signProjectKey } from '@pg-pilot/types/project-keys';
import { Redis } from 'ioredis';
import WebSocket from 'ws';
import { createGateway, type Gateway } from './app';
import type { DirectoryLike, ProjectInfo } from './directory';
import { loadEnv } from './env';

/**
 * The real gateway (HTTP server, WebSocket, Redis rate limits) against a fake PostgREST and a fake
 * agent that record what they receive. Needs Redis (pnpm infra:up); REDIS_URL defaults to the dev one.
 */
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6389';
const SECRET = 'project-secret-'.repeat(4);
const INTERNAL = 'internal-secret-'.repeat(3);
const ROLE_BASE = 'spx_u_testbase';
const ROW_MARKER = 'ROW-DATA-MARKER-9f3a';
const QUERY_MARKER = 'leak-marker@example.com';

const refOf = () => randomBytes(10).toString('hex');
const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// --- fakes -------------------------------------------------------------------------------------

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  );
}

function fakePostgrest() {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      const path = (req.url ?? '').split('?')[0];
      if (path === '/big') {
        res
          .writeHead(200, { 'content-type': 'text/plain', 'content-length': '5000' })
          .end('x'.repeat(5000));
      } else if (path === '/chunky') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.write('x'.repeat(1500));
        setTimeout(() => res.end('y'.repeat(4000)), 50);
      } else if (path === '/slow') {
        setTimeout(() => res.writeHead(200).end('late'), 1500);
      } else {
        res.writeHead(200, { 'content-type': 'application/json', 'x-secret-header': 'dropped' });
        res.end(JSON.stringify([{ note: ROW_MARKER }]));
      }
    });
  });
  return { server, seen };
}

function fakeAgent(postgrestPort: number) {
  const streams: ServerResponse[] = [];
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && /^\/v1\/dataapi\/[^/]+$/.test(url)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(
        JSON.stringify({ status: 'RUNNING', port: postgrestPort, statusMessage: null }),
      );
    }
    if (req.method === 'GET' && /\/v1\/realtime\/[^/]+\/stream$/.test(url)) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: ready\ndata: {}\n\n');
      streams.push(res);
      return;
    }
    if (req.method === 'POST' && /\/v1\/realtime\/[^/]+\/visible$/.test(url)) {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as { pk: { id: number } };
        // Some answers are slow, so they arrive out of order.
        setTimeout(
          () => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                visible: true,
                row: { id: body.pk.id, owner: body.pk.id % 2 === 1 ? 'a' : 'b' },
                truncated: false,
              }),
            );
          },
          body.pk.id % 3 === 1 ? 80 : 0,
        );
      });
      return;
    }
    res.writeHead(404).end();
  });
  return {
    server,
    push: (change: {
      op: string;
      schema: string;
      table: string;
      pk: Record<string, unknown>;
      seq: number;
    }) => {
      for (const stream of streams)
        stream.write(`event: change\ndata: ${JSON.stringify(change)}\n\n`);
    },
    streamCount: () => streams.length,
    closeStreams: () => streams.forEach((stream) => stream.end()),
  };
}

// --- harness ------------------------------------------------------------------------------------

let postgrest: ReturnType<typeof fakePostgrest>;
let agent: ReturnType<typeof fakeAgent>;
let gateway: Gateway;
let base: string;
let wsBase: string;
const projects = new Map<string, ProjectInfo>();
const logs: string[] = [];

function addProject(
  overrides: Partial<ProjectInfo> = {},
  dataApi: Partial<ProjectInfo['dataApi']> = {},
) {
  const ref = refOf();
  const info: ProjectInfo = {
    projectId: `id-${ref}`,
    ref,
    status: 'ACTIVE',
    tier: 'STARTER',
    instanceId: `instance-${ref}`,
    roleName: ROLE_BASE,
    agentUrl: `http://127.0.0.1:${(agent.server.address() as AddressInfo).port}`,
    jwtSecret: SECRET,
    dataApi: {
      enabled: true,
      exposedSchemas: ['public'],
      maxRows: 1000,
      corsOrigins: [],
      internalSecret: INTERNAL,
      ...dataApi,
    },
    realtime: { enabled: true, tables: ['public.notes'] },
    loadedAt: Date.now(),
    ...overrides,
  };
  projects.set(ref, info);
  const keys = {
    anon: signProjectKey(SECRET, { ref, role: 'anon', iat: now() - 10 }),
    service: signProjectKey(SECRET, { ref, role: 'service_role', iat: now() - 10 }),
  };
  return { ref, info, keys };
}

const call = (ref: string, path: string, init: RequestInit = {}) =>
  fetch(`${base}/p/${ref}${path}`, init);
const authed = (key: string, extra: Record<string, string> = {}) => ({
  apikey: key,
  authorization: `Bearer ${key}`,
  ...extra,
});

beforeAll(async () => {
  postgrest = fakePostgrest();
  const pgPort = await listen(postgrest.server);
  agent = fakeAgent(pgPort);
  await listen(agent.server);

  const directory: DirectoryLike = {
    get: async (ref) => {
      const info = projects.get(ref);
      return info ? { ...info, loadedAt: Date.now() } : null;
    },
    invalidate: () => undefined,
    publicBucket: async () => null,
    dataApiTargets: async () => [],
    ping: async () => true,
    close: async () => undefined,
  };
  const env = loadEnv({
    NODE_ENV: 'test',
    AGENT_SHARED_SECRET: 'agent-secret-'.repeat(4),
    SECRETS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    REDIS_URL,
    DATABASE_URL: 'postgres://unused',
    MAX_BODY_BYTES: '1000',
    MAX_RESPONSE_BYTES: '2000',
    REQUEST_TIMEOUT_MS: '400',
    RATE_LIMIT_PER_PROJECT: '15',
    RATE_LIMIT_PER_KEY: '8',
    LOG_LEVEL: 'info',
  });
  gateway = await createGateway(env, {
    directory,
    logStream: { write: (line) => void logs.push(line) },
  });
  await gateway.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (gateway.app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}`;
}, 30_000);

afterAll(async () => {
  await gateway.close();
  postgrest.server.close();
  agent.closeStreams();
  agent.server.closeAllConnections();
  agent.server.close();
  postgrest.server.closeAllConnections();
  // Rate limit counters of this run are left to expire (60 s windows); the test refs are random.
  const redis = new Redis(REDIS_URL);
  await redis.quit();
});

// --- websocket helpers -----------------------------------------------------------------------------

interface Socket {
  ws: WebSocket;
  messages: { type: string; [key: string]: unknown }[];
  closed: Promise<number>;
  waitFor(
    predicate: (m: Socket['messages'][number]) => boolean,
    ms?: number,
  ): Promise<Socket['messages'][number]>;
}

function connect(ref: string, key: string | null): Socket {
  const url = `${wsBase}/p/${ref}/realtime/v1/websocket${key ? `?apikey=${key}` : ''}`;
  const ws = new WebSocket(url);
  const messages: Socket['messages'] = [];
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  ws.on('error', () => undefined);
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
  return {
    ws,
    messages,
    closed,
    async waitFor(predicate, ms = 4000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const found = messages.find(predicate);
        if (found) return found;
        await sleep(20);
      }
      throw new Error(`timed out; got ${JSON.stringify(messages)}`);
    },
  };
}

describe('websocket authentication', () => {
  it('closes with 4401 when there is no key or the key is wrong', async () => {
    const { ref } = addProject();
    expect(await connect(ref, null).closed).toBe(4401);
    expect(await connect(ref, 'not-a-token').closed).toBe(4401);
    const foreign = signProjectKey('another-secret-'.repeat(4), {
      ref,
      role: 'service_role',
      iat: now() - 10,
    });
    expect(await connect(ref, foreign).closed).toBe(4401);
    const otherProjectKey = signProjectKey(SECRET, { ref: refOf(), role: 'anon', iat: now() - 10 });
    expect(await connect(ref, otherProjectKey).closed).toBe(4401);
  });

  it('closes with 4401 for an expired key and an expired end user token', async () => {
    const { ref } = addProject();
    const expired = signProjectKey(SECRET, { ref, role: 'anon', iat: now() - 11 * 365 * 86_400 });
    expect(await connect(ref, expired).closed).toBe(4401);
    const user = signHs256(SECRET, { role: 'authenticated', sub: 'u1', exp: now() - 300 });
    expect(await connect(ref, user).closed).toBe(4401);
  });

  it('accepts anon, service_role and an end user token, each with its own role', async () => {
    const { ref, keys } = addProject();
    const anon = connect(ref, keys.anon);
    const service = connect(ref, keys.service);
    const user = connect(
      ref,
      signHs256(SECRET, { role: 'authenticated', sub: 'u1', exp: now() + 300 }),
    );
    expect((await anon.waitFor((m) => m.type === 'ready')).role).toBe('anon');
    expect((await service.waitFor((m) => m.type === 'ready')).role).toBe('service_role');
    expect((await user.waitFor((m) => m.type === 'ready')).role).toBe('authenticated');
    [anon, service, user].forEach((socket) => socket.ws.close());
  });

  it('closes with 4403 when realtime is off, and 4401 for an unknown ref (no hint which)', async () => {
    const off = addProject({ realtime: { enabled: false, tables: [] } });
    expect(await connect(off.ref, off.keys.anon).closed).toBe(4403);
    const { keys } = addProject();
    expect(await connect(refOf(), keys.anon).closed).toBe(4401);
  });
});

describe('subscriptions and filters', () => {
  it('delivers only events matching an eq filter, and refuses unpublished tables', async () => {
    const { ref, keys } = addProject({ realtime: { enabled: true, tables: ['public.notes'] } });
    const socket = connect(ref, keys.anon);
    await socket.waitFor((m) => m.type === 'ready');
    socket.ws.send(
      JSON.stringify({
        type: 'subscribe',
        id: 'mine',
        table: 'public.notes',
        filter: { column: 'owner', eq: 'a' },
      }),
    );
    socket.ws.send(JSON.stringify({ type: 'subscribe', id: 'secret', table: 'public.secrets' }));
    await socket.waitFor((m) => m.type === 'subscribed' && m.id === 'mine');
    expect((await socket.waitFor((m) => m.type === 'error' && m.id === 'secret')).message).toMatch(
      /not published/,
    );

    const end = Date.now() + 4000;
    while (agent.streamCount() === 0 && Date.now() < end) await sleep(20);
    // Odd ids belong to owner "a" in the fake agent, even ids to "b".
    for (const id of [1, 2, 3, 4, 5])
      agent.push({ op: 'INSERT', schema: 'public', table: 'notes', pk: { id }, seq: id });
    await socket.waitFor((m) => m.type === 'event' && (m.new as { id: number }).id === 5);
    const ids = socket.messages
      .filter((m) => m.type === 'event')
      .map((m) => (m.new as { id: number }).id);
    expect(ids).toEqual([1, 3, 5]);
    socket.ws.close();
  });

  it('delivers in commit order even when the agent answers out of order', async () => {
    const { ref, keys } = addProject();
    const socket = connect(ref, keys.service);
    await socket.waitFor((m) => m.type === 'ready');
    socket.ws.send(JSON.stringify({ type: 'subscribe', id: 'all', table: 'public.notes' }));
    await socket.waitFor((m) => m.type === 'subscribed');
    const end = Date.now() + 4000;
    while (agent.streamCount() === 0 && Date.now() < end) await sleep(20);
    for (const id of [1, 2, 3, 4, 5, 6, 7])
      agent.push({ op: 'UPDATE', schema: 'public', table: 'notes', pk: { id }, seq: 100 + id });
    await socket.waitFor((m) => m.type === 'event' && (m.new as { id: number }).id === 7);
    expect(socket.messages.filter((m) => m.type === 'event').map((m) => m.commit_seq)).toEqual([
      101, 102, 103, 104, 105, 106, 107,
    ]);
    socket.ws.close();
  });

  it('closes the connection with 4429 once the plan limit is reached', async () => {
    const { ref, keys } = addProject();
    const limit = REALTIME_LIMITS.STARTER.connections;
    const open = Array.from({ length: limit }, () => connect(ref, keys.anon));
    await Promise.all(open.map((socket) => socket.waitFor((m) => m.type === 'ready', 8000)));
    expect(await connect(ref, keys.anon).closed).toBe(4429);
    open.forEach((socket) => socket.ws.close());
  }, 20_000);
});

describe('rest limits', () => {
  it('answers 413 for a body over the limit', async () => {
    const { ref, keys } = addProject();
    const res = await call(ref, '/rest/v1/echo', {
      method: 'POST',
      headers: authed(keys.anon, { 'content-type': 'application/json' }),
      body: JSON.stringify({ blob: 'x'.repeat(2000) }),
    });
    expect(res.status).toBe(413);
    const small = await call(ref, '/rest/v1/echo', {
      method: 'POST',
      headers: authed(keys.anon, { 'content-type': 'application/json' }),
      body: '{"ok":true}',
    });
    expect(small.status).toBe(200);
  });

  it('refuses a response over the cap, declared or streamed', async () => {
    const { ref, keys } = addProject();
    const declared = await call(ref, '/rest/v1/big', { headers: authed(keys.anon) });
    expect(declared.status).toBe(502);
    expect(await declared.text()).toContain('too large');
    // Without a content-length the stream is cut at the cap: never the full 5 500 bytes.
    let received = 0;
    try {
      const streamed = await call(ref, '/rest/v1/chunky', { headers: authed(keys.anon) });
      received = (await streamed.arrayBuffer()).byteLength;
    } catch {
      received = 0;
    }
    expect(received).toBeLessThan(5500);
  });

  it('answers 504 when PostgREST is slower than the request timeout', async () => {
    const { ref, keys } = addProject();
    const started = Date.now();
    const res = await call(ref, '/rest/v1/slow', { headers: authed(keys.anon) });
    expect(res.status).toBe(504);
    expect(Date.now() - started).toBeLessThan(1400);
  });
});

describe('cors', () => {
  it('answers an allowed origin, a preflight, and nothing for a disallowed origin', async () => {
    const { ref, keys } = addProject({}, { corsOrigins: ['https://app.example.com'] });
    const ok = await call(ref, '/rest/v1/echo', {
      headers: authed(keys.anon, { origin: 'https://app.example.com' }),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(ok.headers.get('access-control-expose-headers')).toContain('content-range');

    const bad = await call(ref, '/rest/v1/echo', {
      headers: authed(keys.anon, { origin: 'https://evil.example.com' }),
    });
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();

    const preflight = await call(ref, '/rest/v1/echo', {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example.com', 'access-control-request-method': 'POST' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-spernix-client');

    const badPreflight = await call(ref, '/rest/v1/echo', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example.com', 'access-control-request-method': 'POST' },
    });
    expect(badPreflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(badPreflight.headers.get('access-control-allow-methods')).toBeNull();
  });

  it('"*" allows any origin without credentials semantics', async () => {
    const { ref, keys } = addProject({}, { corsOrigins: ['*'] });
    const res = await call(ref, '/rest/v1/echo', {
      headers: authed(keys.anon, { origin: 'https://anything.example.org' }),
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('allows no cross-origin access by default', async () => {
    const { ref, keys } = addProject();
    const res = await call(ref, '/rest/v1/echo', {
      headers: authed(keys.anon, { origin: 'https://app.example.com' }),
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('rate limits', () => {
  it('limits one key to 8 requests per window with Retry-After', async () => {
    const { ref, keys } = addProject();
    const statuses: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 10; i++) {
      const res = await call(ref, '/rest/v1/echo', { headers: authed(keys.anon) });
      statuses.push(res.status);
      if (res.status === 429) retryAfter ??= res.headers.get('retry-after');
    }
    expect(statuses.slice(0, 8).every((status) => status === 200)).toBe(true);
    expect(statuses.slice(8)).toEqual([429, 429]);
    expect(Number(retryAfter)).toBeGreaterThan(0);
    expect(Number(retryAfter)).toBeLessThanOrEqual(60);
    // Another key of the same project is not limited by the first one's counter.
    expect((await call(ref, '/rest/v1/echo', { headers: authed(keys.service) })).status).toBe(200);
  });

  it('limits a whole project to 15 requests per window across its keys', async () => {
    const { ref, keys } = addProject();
    const statuses: number[] = [];
    for (let i = 0; i < 18; i++) {
      const key = i % 2 === 0 ? keys.anon : keys.service;
      statuses.push((await call(ref, '/rest/v1/echo', { headers: authed(key) })).status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(15);
    expect(statuses.filter((status) => status === 429)).toHaveLength(3);
  });
});

describe('unknown projects and bad keys', () => {
  it('answers an unknown ref with a bare 404 that says nothing', async () => {
    const { keys } = addProject();
    const unknown = await call(refOf(), '/rest/v1/echo', { headers: authed(keys.anon) });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ message: 'Not found' });
    const noRef = await fetch(`${base}/rest/v1/echo`, { headers: authed(keys.anon) });
    expect(noRef.status).toBe(404);
    expect(await noRef.json()).toEqual({ message: 'Not found' });
    const odd = await call(refOf(), '/something/else');
    expect(await odd.json()).toEqual({ message: 'Not found' });
  });

  it('answers 401 for missing and wrong keys, and 404 when the Data API is off', async () => {
    const { ref, keys } = addProject();
    expect((await call(ref, '/rest/v1/echo')).status).toBe(401);
    const wrong = signProjectKey('another-secret-'.repeat(4), {
      ref,
      role: 'anon',
      iat: now() - 10,
    });
    expect((await call(ref, '/rest/v1/echo', { headers: authed(wrong) })).status).toBe(401);
    const off = addProject({}, { enabled: false });
    expect((await call(off.ref, '/rest/v1/echo', { headers: authed(off.keys.anon) })).status).toBe(
      404,
    );
    expect((await call(ref, '/rest/v1/echo', { headers: authed(keys.anon) })).status).toBe(200);
  });
});

describe('what reaches PostgREST', () => {
  it('replaces the caller credentials and drops internal and unlisted headers', async () => {
    const { ref, keys } = addProject();
    postgrest.seen.length = 0;
    const res = await call(ref, '/rest/v1/echo?select=*', {
      headers: authed(keys.anon, {
        cookie: 'session=abc',
        'x-forwarded-for': '203.0.113.9',
        'x-spernix-role': 'service_role',
        'x-spernix-internal': '1',
        'x-custom': 'nope',
        prefer: 'count=exact',
        'accept-profile': 'public',
      }),
    });
    expect(res.status).toBe(200);
    // Response headers from PostgREST outside the allowlist do not come back either.
    expect(res.headers.get('x-secret-header')).toBeNull();
    const upstream = postgrest.seen.at(-1)!;
    const headers = upstream.headers;
    expect(headers.authorization).toMatch(/^Bearer /);
    expect(headers.authorization).not.toContain(keys.anon);
    const claims = JSON.parse(
      Buffer.from(String(headers.authorization).split('.')[1]!, 'base64url').toString(),
    ) as Record<string, unknown>;
    expect(claims.role).toBe(`${ROLE_BASE}_anon`);
    expect(claims.spx_role).toBe('anon');
    expect(headers.apikey).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(headers['x-forwarded-for']).toBeUndefined();
    expect(headers['x-custom']).toBeUndefined();
    expect(Object.keys(headers).filter((name) => name.startsWith('x-spernix'))).toEqual([]);
    expect(headers.prefer).toBe('count=exact');
    expect(headers['accept-profile']).toBe('public');
  });
});

describe('logs', () => {
  it('exposes public storage errors to browsers through CORS', async () => {
    const { ref } = addProject();
    const res = await call(ref, '/storage/v1/object/public/missing/file.txt', {
      headers: { origin: 'http://127.0.0.1:4310' },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toEqual({ message: 'Not found' });
  });
  it('never contain keys, internal secrets, query strings or row data', async () => {
    const { ref, keys } = addProject();
    logs.length = 0;
    const res = await call(ref, `/rest/v1/echo?email=eq.${QUERY_MARKER}`, {
      headers: authed(keys.service),
    });
    expect(await res.text()).toContain(ROW_MARKER);
    await call(ref, '/rest/v1/echo', { headers: authed('garbage-token-value') });
    await sleep(100);
    const text = logs.join('\n');
    expect(text.length).toBeGreaterThan(0);
    for (const secret of [
      keys.service,
      keys.anon,
      INTERNAL,
      SECRET,
      ROW_MARKER,
      QUERY_MARKER,
      'garbage-token-value',
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

it('explains quota errors to SDK callers while retaining GET and DELETE access', async () => {
  const { ref, keys } = addProject({ quotaReadOnly: true });
  for (const method of ['POST', 'PATCH', 'PUT']) {
    const response = await call(ref, '/rest/v1/notes', {
      method,
      headers: authed(keys.service, { 'content-type': 'application/json' }),
      body: '{}',
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'quota_exceeded',
      message: expect.stringContaining('Storage limit reached'),
    });
  }
  for (const method of ['GET', 'DELETE']) {
    const response = await call(ref, '/rest/v1/notes', { method, headers: authed(keys.service) });
    expect(response.status).toBe(200);
    await response.text();
  }
});
