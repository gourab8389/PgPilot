import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { Redis } from 'ioredis';
import { AgentClient } from './agent';
import { cachedAuthenticate, extractToken } from './auth';
import { ProjectDirectory, type DirectoryLike } from './directory';
import type { GatewayEnv } from './env';
import { CORS_ALLOW_HEADERS, CORS_EXPOSE_HEADERS, corsOrigin, hitAll, Metrics } from './limits';
import { RealtimeGateway } from './realtime';
import { DataApiRuntime, proxyRest } from './rest';
import { StorageGateway } from './storage';

const REF = /^[a-z0-9]{20}$/;
const NOT_FOUND = { message: 'Not found' } as const;

export interface Gateway {
  app: FastifyInstance;
  realtime: RealtimeGateway;
  directory: DirectoryLike;
  close(): Promise<void>;
}

/** Project ref from the host (<ref>.<base domain>), or in development from /p/<ref> or x-spernix-ref. */
export function resolveRef(
  env: Pick<GatewayEnv, 'GATEWAY_BASE_DOMAIN' | 'NODE_ENV'>,
  host: string | undefined,
  url: string,
  header: string | undefined,
): { ref: string | null; path: string } {
  const [path] = url.split('?') as [string];
  const suffix = `.${env.GATEWAY_BASE_DOMAIN}`;
  const bare = host?.split(':')[0]?.toLowerCase();
  if (bare?.endsWith(suffix)) {
    const ref = bare.slice(0, -suffix.length);
    return { ref: REF.test(ref) ? ref : null, path };
  }
  if (env.NODE_ENV === 'production') return { ref: null, path };
  const prefixed = /^\/p\/([a-z0-9]{20})(\/.*)?$/.exec(path);
  if (prefixed) return { ref: prefixed[1]!, path: prefixed[2] ?? '/' };
  return { ref: header && REF.test(header) ? header : null, path };
}

export interface GatewayDeps {
  directory?: DirectoryLike;
  /** Where the structured log lines go (default: stdout). Tests capture them. */
  logStream?: { write(line: string): void };
}

export async function createGateway(env: GatewayEnv, deps: GatewayDeps = {}): Promise<Gateway> {
  const app = Fastify({
    // Request bodies are forwarded as they are: only the size is limited.
    bodyLimit: env.MAX_BODY_BYTES,
    logger: {
      level: env.LOG_LEVEL,
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      // Keys, tokens and bodies never reach the logs.
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.apikey',
          'req.headers.cookie',
          'req.body',
          'res.body',
        ],
        censor: '[redacted]',
      },
      serializers: {
        // The path without its query string: filters can contain user data.
        req: (req) => ({
          method: req.method,
          path: String(req.url).includes('/storage/v1/')
            ? '/storage/v1/[redacted]'
            : String(req.url).split('?')[0],
          hostname: req.hostname,
        }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    },
    disableRequestLogging: false,
    trustProxy: false,
  });
  // The request id travels back so a client can quote it in a bug report.
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (request, payload, done) => {
    if (request.url.includes('/storage/v1/')) return done(null, payload);
    void (async () => {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const value of payload) {
        const chunk = Buffer.from(value);
        size += chunk.length;
        if (size > env.MAX_BODY_BYTES)
          throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
        chunks.push(chunk);
      }
      done(null, Buffer.concat(chunks));
    })().catch((error: Error) => done(error));
  });

  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false });
  redis.on('error', () => undefined);
  const subscriber = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  subscriber.on('error', () => undefined);
  const directory: DirectoryLike = deps.directory ?? new ProjectDirectory(env);
  const agent = new AgentClient(env.AGENT_SHARED_SECRET);
  const metrics = new Metrics();
  const storage = new StorageGateway(env, redis, directory, metrics);
  const runtime = new DataApiRuntime(agent, env.DATAAPI_IDLE_MINUTES * 60_000);
  runtime.startSweeper(() => directory.dataApiTargets());

  // Rotating a key drops the cached secret at once (the short TTL is the fallback).
  await subscriber.subscribe('gw:invalidate').catch(() => undefined);
  subscriber.on('message', (_channel, ref) => directory.invalidate(ref === '*' ? undefined : ref));

  const realtime = new RealtimeGateway(
    directory,
    agent,
    metrics,
    (req) =>
      resolveRef(env, req.headers.host, req.url ?? '/', header(req.headers['x-spernix-ref'])).ref,
    (ref, count) =>
      void redis.set(`gw:conns:${ref}`, String(count), 'EX', 300).catch(() => undefined),
  );
  app.server.on('upgrade', (req, socket, head) => {
    const { path } = resolveRef(
      env,
      req.headers.host,
      req.url ?? '/',
      header(req.headers['x-spernix-ref']),
    );
    if (path.startsWith('/realtime/v1/websocket')) realtime.handleUpgrade(req, socket, head);
    else socket.destroy();
  });

  app.get('/health', async () => ({ status: 'ok', service: 'spernix-gateway' }));
  app.get('/ready', async (_req, reply) => {
    const ready = (await directory.ping()) && redis.status === 'ready';
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ready' : 'not_ready' });
  });
  app.get('/metrics', async (request, reply) => {
    if (!env.METRICS_TOKEN || request.headers.authorization !== `Bearer ${env.METRICS_TOKEN}`) {
      return reply.code(404).send(NOT_FOUND);
    }
    return { projects: metrics.snapshot(), realtime: 'see per-project connection counts in logs' };
  });

  app.all('/*', async (request, reply) => {
    const started = Date.now();
    const { ref, path } = resolveRef(
      env,
      request.headers.host,
      request.url,
      header(request.headers['x-spernix-ref']),
    );
    if (!ref) return reply.code(404).send(NOT_FOUND);
    const project = await directory.get(ref).catch(() => null);
    if (!project) return reply.code(404).send(NOT_FOUND);

    const done = (route: 'rest' | 'storage', status: number) =>
      metrics.record(ref, route, status, Date.now() - started);

    if (path.startsWith('/storage/v1/object/public/')) {
      const status = await publicObject(request, reply, project, path, agent, directory, env);
      done('storage', status);
      return reply;
    }
    if (path.startsWith('/storage/v1/')) return storage.handle(request, reply, project, path);
    if (!path.startsWith('/rest/v1')) return reply.code(404).send(NOT_FOUND);

    // --- CORS (the project's own list) ------------------------------------------------------------------------
    const origin = header(request.headers.origin);
    const allowed = corsOrigin(origin, project.dataApi.corsOrigins);
    if (allowed) {
      reply.header('access-control-allow-origin', allowed).header('vary', 'Origin');
      reply.header('access-control-expose-headers', CORS_EXPOSE_HEADERS);
    }
    if (request.method === 'OPTIONS') {
      if (allowed) {
        reply
          .header('access-control-allow-methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS')
          .header('access-control-allow-headers', CORS_ALLOW_HEADERS)
          .header('access-control-max-age', '600');
      }
      done('rest', 204);
      return reply.code(204).send();
    }

    // --- authentication ------------------------------------------------------------------------------------------
    const token = extractToken(request.headers);
    const principal = token ? cachedAuthenticate(token, project) : null;
    if (!principal) {
      done('rest', 401);
      return reply.code(401).send({ message: 'Invalid or missing API key' });
    }
    if (
      !project.dataApi.enabled ||
      project.status !== 'ACTIVE' ||
      !project.instanceId ||
      !project.dataApi.internalSecret
    ) {
      done('rest', 404);
      return reply.code(404).send({ message: 'The Data API is not enabled for this project' });
    }

    if (project.quotaReadOnly && ['POST', 'PATCH', 'PUT'].includes(request.method)) {
      done('rest', 403);
      return reply
        .code(403)
        .send({
          code: 'quota_exceeded',
          message:
            'Storage limit reached. Inserts, updates and POST RPC calls are blocked. Increase quota, delete data or use Storage insights to free space.',
        });
    }

    // --- rate limits (Redis, shared by every gateway) -------------------------------------------------------------
    try {
      const limited = await hitAll(redis, [
        { key: `p:${ref}`, limit: env.RATE_LIMIT_PER_PROJECT },
        { key: `k:${ref}:${principal.keyId}`, limit: env.RATE_LIMIT_PER_KEY },
      ]);
      if (!limited.allowed) {
        done('rest', 429);
        return reply
          .code(429)
          .header('retry-after', String(limited.resetSeconds))
          .send({ message: 'Too many requests' });
      }
      reply.header('x-ratelimit-remaining', String(limited.remaining));
    } catch {
      // Without Redis the limits cannot be enforced: refuse rather than run unlimited.
      done('rest', 503);
      return reply.code(503).send({ message: 'Temporarily unavailable' });
    }

    await proxyRest(
      request,
      reply,
      project,
      principal,
      runtime,
      env,
      path.slice('/rest/v1'.length) || '/',
    );
    done('rest', reply.statusCode);
    // The body is streamed by proxyRest: tell Fastify the reply is already being handled.
    return reply;
  });

  return {
    app,
    realtime,
    directory,
    async close() {
      storage.close();
      runtime.stop();
      await realtime.close();
      await app.close();
      redis.disconnect();
      subscriber.disconnect();
      await directory.close();
    },
  };
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Public bucket objects through the agent: cache headers and Range. 404 for anything not public. */
async function publicObject(
  request: FastifyRequest,
  reply: FastifyReply,
  project: { projectId: string; agentUrl: string | null },
  path: string,
  agent: AgentClient,
  directory: DirectoryLike,
  _env: GatewayEnv,
): Promise<number> {
  const fail = (status: number, body: { message: string }) => {
    void reply.code(status).send(body);
    return status;
  };
  // Public objects, including errors, must be readable by cross-origin browser clients.
  reply.header('access-control-allow-origin', '*');
  reply.header('access-control-expose-headers', 'content-range, etag, x-request-id');
  if (request.method === 'OPTIONS') {
    reply.header('access-control-allow-methods', 'GET, HEAD, OPTIONS');
    reply.header('access-control-allow-headers', 'x-spernix-client, range');
    void reply.code(204).send();
    return 204;
  }
  const rest = path.slice('/storage/v1/object/public/'.length);
  const slash = rest.indexOf('/');
  if (slash < 1 || !project.agentUrl) return fail(404, NOT_FOUND);
  let key: string;
  try {
    key = decodeURIComponent(rest.slice(slash + 1));
  } catch {
    return fail(404, NOT_FOUND);
  }
  let bucketName: string;
  try {
    bucketName = decodeURIComponent(rest.slice(0, slash));
  } catch {
    return fail(404, NOT_FOUND);
  }
  const bucket = await directory.publicBucket(project.projectId, bucketName);
  if (!bucket || key.length === 0) return fail(404, NOT_FOUND);

  const agentPath = `/v1/storage/buckets/${bucket.backendName}/public-object?key=${encodeURIComponent(key)}`;
  const { url, init } = agent.signed(project.agentUrl, 'GET', agentPath);
  const range = header(request.headers.range);
  const headers = { ...(init.headers as Record<string, string>), ...(range ? { range } : {}) };
  let upstream: Response;
  try {
    upstream = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(60_000) });
  } catch {
    return fail(502, { message: 'Storage is unavailable' });
  }
  if (upstream.status === 404 || !upstream.body) return fail(404, NOT_FOUND);
  if (!upstream.ok && upstream.status !== 206)
    return fail(502, { message: 'Storage is unavailable' });

  if (
    request.headers['if-none-match'] &&
    request.headers['if-none-match'] === upstream.headers.get('etag')
  ) {
    await upstream.body.cancel();
    reply.header('etag', String(request.headers['if-none-match']));
    void reply.code(304).send();
    return 304;
  }

  reply.code(upstream.status);
  for (const name of [
    'content-type',
    'content-length',
    'content-range',
    'etag',
    'accept-ranges',
    'x-content-type-options',
    'content-security-policy',
  ]) {
    const value = upstream.headers.get(name);
    if (value) reply.header(name, value);
  }
  reply.header('cache-control', 'public, max-age=60, stale-while-revalidate=300');
  reply.header('access-control-allow-origin', '*');
  void reply.send(Readable.fromWeb(upstream.body as never));
  return upstream.status;
}
