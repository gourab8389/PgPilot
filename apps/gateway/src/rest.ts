import { Agent, request as httpRequest, type IncomingMessage } from 'node:http';
import { Transform } from 'node:stream';
import { DATA_API_LIMITS } from '@pg-pilot/types';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AgentClient, AgentError } from './agent';
import { internalTokenFor, type Principal } from './auth';
import type { ProjectInfo } from './directory';

/** Request headers that may reach PostgREST. Everything else (cookies, auth, forwarded-for) is dropped. */
const REQUEST_ALLOWLIST = [
  'accept',
  'accept-profile',
  'content-profile',
  'content-type',
  'prefer',
  'range',
  'range-unit',
  'if-match',
  'if-none-match',
  'x-client-info',
];
const RESPONSE_ALLOWLIST = [
  'content-type',
  'content-range',
  'content-location',
  'location',
  'preference-applied',
  'etag',
  'content-profile',
  'vary',
];

interface Running {
  port: number;
  checkedAt: number;
}

/** Keeps each project's PostgREST running while it is used, starts it on demand, stops it when idle. */
export class DataApiRuntime {
  private readonly known = new Map<string, Running>();
  private readonly starting = new Map<string, Promise<number>>();
  private readonly lastRequest = new Map<string, { at: number; agentUrl: string }>();
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly agent: AgentClient,
    private readonly idleMs: number,
  ) {}

  startSweeper(adopt: () => Promise<{ instanceId: string; agentUrl: string }[]>): void {
    this.sweeper = setInterval(() => {
      void (async () => {
        try {
          // Running instances nobody tracks yet (after a gateway restart) start their idle clock now.
          for (const target of await adopt()) {
            if (this.lastRequest.has(target.instanceId)) continue;
            const status = await this.agent.dataApiStatus(target.agentUrl, target.instanceId).catch(() => null);
            if (status?.status === 'RUNNING') {
              this.lastRequest.set(target.instanceId, { at: Date.now(), agentUrl: target.agentUrl });
            }
          }
          const now = Date.now();
          for (const [instanceId, seen] of this.lastRequest) {
            if (now - seen.at < this.idleMs) continue;
            await this.agent.dataApiStop(seen.agentUrl, instanceId).catch(() => undefined);
            this.lastRequest.delete(instanceId);
            this.known.delete(instanceId);
          }
        } catch {
          // The next tick tries again.
        }
      })();
    }, 30_000);
    this.sweeper.unref();
  }

  stop(): void {
    clearInterval(this.sweeper);
  }

  /** The loopback port of the running PostgREST. Starts it when it was stopped for being idle. */
  async port(project: ProjectInfo, startupTimeoutMs = 10_000): Promise<number> {
    const instanceId = project.instanceId!;
    const agentUrl = project.agentUrl!;
    this.lastRequest.set(instanceId, { at: Date.now(), agentUrl });
    const known = this.known.get(instanceId);
    if (known && Date.now() - known.checkedAt < 5000) return known.port;

    let pending = this.starting.get(instanceId);
    if (!pending) {
      pending = (async () => {
        let status = await this.agent.dataApiStatus(agentUrl, instanceId);
        if (status.status === 'IDLE_STOPPED') status = await this.agent.dataApiStart(agentUrl, instanceId);
        if (status.status !== 'RUNNING' || !status.port) throw new AgentError(503, 'The Data API is not running');
        this.known.set(instanceId, { port: status.port, checkedAt: Date.now() });
        return status.port;
      })().finally(() => this.starting.delete(instanceId));
      this.starting.set(instanceId, pending);
    }
    return Promise.race([
      pending,
      new Promise<number>((_, reject) =>
        setTimeout(() => reject(new AgentError(503, 'The Data API is starting')), startupTimeoutMs).unref(),
      ),
    ]);
  }

  forget(instanceId: string): void {
    this.known.delete(instanceId);
  }
}

/** Keep-alive connections to the PostgREST containers (no new TCP connection per request). */
const UPSTREAM_AGENT = new Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 64 });

class Capped extends Transform {
  private bytes = 0;
  constructor(private readonly limit: number) {
    super();
  }
  override _transform(chunk: Buffer, _encoding: string, done: (error?: Error | null, data?: Buffer) => void) {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) return done(new Error('response too large'));
    done(null, chunk);
  }
}

/** Forwards one request to the project's PostgREST with a fresh internal token. */
export async function proxyRest(
  request: FastifyRequest,
  reply: FastifyReply,
  project: ProjectInfo,
  principal: Principal,
  runtime: DataApiRuntime,
  limits: { MAX_RESPONSE_BYTES: number; REQUEST_TIMEOUT_MS: number },
  restPath: string,
): Promise<void> {
  let port: number;
  try {
    port = await runtime.port(project);
  } catch (error) {
    const starting = error instanceof AgentError && /starting/.test(error.message);
    return void reply
      .code(503)
      .header('retry-after', starting ? '2' : '5')
      .send({ message: starting ? 'The Data API is starting, try again in a moment' : 'The Data API is unavailable' });
  }

  const headers: Record<string, string> = {};
  for (const name of REQUEST_ALLOWLIST) {
    const value = request.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  // Incoming credentials never reach PostgREST; this token is the only way in.
  headers.authorization = `Bearer ${internalTokenFor(project, principal, DATA_API_LIMITS.internalJwtSeconds)}`;

  const search = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const body = hasBody ? (request.body as Buffer | undefined) : undefined;
  if (body) headers['content-length'] = String(body.length);

  let upstream: IncomingMessage;
  try {
    upstream = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = httpRequest(
        { host: '127.0.0.1', port, method: request.method, path: `${restPath}${search}`, headers, agent: UPSTREAM_AGENT },
        resolve,
      );
      // One deadline for the whole request, answer headers included.
      outgoing.setTimeout(limits.REQUEST_TIMEOUT_MS, () => outgoing.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  } catch (error) {
    runtime.forget(project.instanceId!);
    const timeout = error instanceof Error && error.name === 'TimeoutError';
    return void reply
      .code(timeout ? 504 : 502)
      .send({ message: timeout ? 'The request took too long' : 'The Data API did not answer' });
  }

  const declared = Number(upstream.headers['content-length'] ?? 0);
  if (declared > limits.MAX_RESPONSE_BYTES) {
    upstream.destroy();
    return void reply.code(502).send({ message: 'The response is too large. Use filters or pagination.' });
  }
  reply.code(upstream.statusCode ?? 502);
  for (const name of RESPONSE_ALLOWLIST) {
    const value = upstream.headers[name];
    if (value) reply.header(name, value);
  }
  const capped = new Capped(limits.MAX_RESPONSE_BYTES);
  capped.on('error', () => upstream.destroy());
  return void reply.send(upstream.pipe(capped));
}
