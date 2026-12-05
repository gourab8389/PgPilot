import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AgentBackupRequest,
  AgentExportRequest,
  AgentOperation,
  AgentRestoreRequest,
  AgentIntrospectRequest,
  AgentIntrospectResponse,
  AgentQueryRequest,
  AgentQueryResponse,
  AgentCapacity,
  AgentErrorBody,
  AgentInstance,
  AgentInstanceSpec,
  PoolerRoute,
  PoolerState,
} from '@pg-pilot/types';
import { signAgentRequest, encodeAgentStream } from '@pg-pilot/types/agent-signing';
import { AGENT_SIGNATURE_HEADER } from '@pg-pilot/types';
import { Readable } from 'node:stream';
import type { Env } from '../config/env.schema';

/** Per-operation timeouts. Creating may pull an image, so it gets the longest. */
export const AGENT_TIMEOUTS_MS = {
  ensure: 10 * 60_000,
  status: 30_000,
  stop: 90_000,
  start: 3 * 60_000,
  delete: 3 * 60_000,
  capacity: 10_000,
  // The first call may pull the PgBouncer image and create both containers.
  routes: 5 * 60_000,
  introspect: 30_000,
  cancel: 10_000,
  // Queries get their own time limit plus room for connecting and the agent's hard deadline.
  queryMargin: 20_000,
  storage: 60_000,
  // Emptying a large bucket takes a while.
  storageDelete: 10 * 60_000,
} as const;

export type AgentFailure = 'unreachable' | 'timeout' | 'rejected';

/**
 * A failed agent call. `message` is safe to store and show: it comes from the agent's error
 * body (which never contains secrets) or is a fixed text.
 */
export class AgentRequestError extends Error {
  constructor(
    readonly failure: AgentFailure,
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'AgentRequestError';
  }
}

/**
 * Signed HTTP client for the agent (see apps/agent). No retries here: BullMQ retries whole jobs,
 * and every agent operation is idempotent.
 */
@Injectable()
export class AgentClient {
  private readonly secret: string;

  constructor(config: ConfigService<Env, true>) {
    this.secret = config.get('AGENT_SHARED_SECRET', { infer: true });
  }

  ensureInstance(agentUrl: string, id: string, spec: AgentInstanceSpec): Promise<AgentInstance> {
    return this.request(agentUrl, 'PUT', `/v1/instances/${id}`, AGENT_TIMEOUTS_MS.ensure, spec);
  }

  getInstance(agentUrl: string, id: string): Promise<AgentInstance> {
    return this.request(agentUrl, 'GET', `/v1/instances/${id}`, AGENT_TIMEOUTS_MS.status);
  }

  stopInstance(agentUrl: string, id: string): Promise<AgentInstance> {
    return this.request(agentUrl, 'POST', `/v1/instances/${id}/stop`, AGENT_TIMEOUTS_MS.stop);
  }

  startInstance(agentUrl: string, id: string): Promise<AgentInstance> {
    return this.request(agentUrl, 'POST', `/v1/instances/${id}/start`, AGENT_TIMEOUTS_MS.start);
  }

  deleteInstance(agentUrl: string, id: string): Promise<AgentInstance> {
    return this.request(agentUrl, 'DELETE', `/v1/instances/${id}`, AGENT_TIMEOUTS_MS.delete);
  }

  rotatePassword(agentUrl: string, id: string, password: string): Promise<{ rotated: true }> {
    return this.request(
      agentUrl,
      'POST',
      `/v1/instances/${id}/rotate-password`,
      AGENT_TIMEOUTS_MS.stop,
      {
        password,
      },
    );
  }

  /** Sends the FULL desired route list; the agent applies it only when it changed. */
  applyPoolerRoutes(agentUrl: string, routes: PoolerRoute[]) {
    return this.request<{ routesHash: string; changed: boolean }>(
      agentUrl,
      'PUT',
      '/v1/pooler/routes',
      AGENT_TIMEOUTS_MS.routes,
      { routes },
    );
  }

  poolerState(agentUrl: string): Promise<PoolerState> {
    return this.request(agentUrl, 'GET', '/v1/pooler/state', AGENT_TIMEOUTS_MS.status);
  }

  capacity(agentUrl: string): Promise<AgentCapacity> {
    return this.request(agentUrl, 'GET', '/v1/capacity', AGENT_TIMEOUTS_MS.capacity);
  }

  /**
   * Runs SQL as the project's role. The credentials in `request` travel only over this signed
   * channel; they are never logged by either side.
   */
  runQuery(agentUrl: string, id: string, request: AgentQueryRequest): Promise<AgentQueryResponse> {
    return this.request(
      agentUrl,
      'POST',
      `/v1/instances/${id}/query`,
      request.timeoutMs + AGENT_TIMEOUTS_MS.queryMargin,
      request,
    );
  }

  cancelQuery(
    agentUrl: string,
    id: string,
    queryId: string,
    role: string,
  ): Promise<{ cancelled: boolean }> {
    return this.request(
      agentUrl,
      'POST',
      `/v1/instances/${id}/query/${queryId}/cancel`,
      AGENT_TIMEOUTS_MS.cancel,
      { role },
    );
  }

  introspect(
    agentUrl: string,
    id: string,
    request: AgentIntrospectRequest,
  ): Promise<AgentIntrospectResponse> {
    return this.request(
      agentUrl,
      'POST',
      `/v1/instances/${id}/introspect`,
      AGENT_TIMEOUTS_MS.introspect,
      request,
    );
  }

  /** Backups, restores and exports run in the background; poll `operation` for the outcome. */
  startBackup(agentUrl: string, id: string, request: AgentBackupRequest): Promise<AgentOperation> {
    return this.request(
      agentUrl,
      'POST',
      `/v1/instances/${id}/backup`,
      AGENT_TIMEOUTS_MS.status,
      request,
    );
  }

  startRestore(
    agentUrl: string,
    id: string,
    request: AgentRestoreRequest,
  ): Promise<AgentOperation> {
    return this.request(
      agentUrl,
      'POST',
      `/v1/instances/${id}/restore`,
      AGENT_TIMEOUTS_MS.status,
      request,
    );
  }

  startExport(agentUrl: string, id: string, request: AgentExportRequest): Promise<AgentOperation> {
    return this.request(
      agentUrl,
      'POST',
      `/v1/instances/${id}/export`,
      AGENT_TIMEOUTS_MS.status,
      request,
    );
  }

  operation(agentUrl: string, operationId: string): Promise<AgentOperation> {
    return this.request(agentUrl, 'GET', `/v1/operations/${operationId}`, AGENT_TIMEOUTS_MS.status);
  }

  /** A signed call for modules that own their own typed wrappers (object storage). */
  call<T>(
    agentUrl: string,
    method: string,
    path: string,
    body?: unknown,
    timeoutMs: number = AGENT_TIMEOUTS_MS.storage,
  ): Promise<T> {
    return this.request(agentUrl, method, path, timeoutMs, body);
  }

  /** Authenticated, backpressured table uploads; the stream is never materialized in memory. */
  async tableImport<T>(
    agentUrl: string,
    path: string,
    body: unknown,
    source: AsyncIterable<Uint8Array>,
  ): Promise<T> {
    const metadata = Buffer.from(JSON.stringify(body)).toString('base64url');
    if (metadata.length > 8192)
      throw new AgentRequestError('rejected', 'Import mapping is too large', 400);
    const headers = signAgentRequest(this.secret, { method: 'POST', path, body: metadata });
    const stream = Readable.from(
      encodeAgentStream(source, this.secret, headers[AGENT_SIGNATURE_HEADER]!),
    );
    const response = await fetch(new URL(path, new URL(agentUrl).origin), {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/x-spernix-table-stream',
        'x-spernix-table-metadata': metadata,
      },
      body: stream as unknown as RequestInit['body'],
      duplex: 'half',
      signal: AbortSignal.timeout(80000),
      redirect: 'error',
    } as RequestInit);
    if (!response.ok) {
      await response.body?.cancel();
      throw new AgentRequestError(
        'rejected',
        'Import failed; no rows were committed',
        response.status,
      );
    }
    return (await response.json()) as T;
  }

  async tableExport(
    agentUrl: string,
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    const { url, init } = this.signedRequest(agentUrl, 'POST', path, body);
    const response = await fetch(url, {
      ...init,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(80000)])
        : AbortSignal.timeout(80000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AgentRequestError('rejected', 'Export failed', response.status);
    }
    return response;
  }

  /** Builds the signed request. Exposed for tests that check it against the agent's verifier. */
  signedRequest(
    agentUrl: string,
    method: string,
    path: string,
    body?: unknown,
  ): { url: string; init: RequestInit } {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...signAgentRequest(this.secret, { method, path, body: payload }),
    };
    if (payload) headers['content-type'] = 'application/json';
    return {
      url: new URL(path, new URL(agentUrl).origin).toString(),
      init: { method, headers, body: payload || undefined, redirect: 'error' },
    };
  }

  private async request<T>(
    agentUrl: string,
    method: string,
    path: string,
    timeoutMs: number,
    body?: unknown,
  ): Promise<T> {
    const { url, init } = this.signedRequest(agentUrl, method, path, body);
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new AgentRequestError('timeout', 'The agent did not respond in time');
      }
      throw new AgentRequestError('unreachable', 'The agent is not reachable');
    }

    const text = await res.text();
    if (!res.ok) {
      let parsed: Partial<AgentErrorBody> = {};
      try {
        parsed = JSON.parse(text) as Partial<AgentErrorBody>;
      } catch {
        // Not JSON: fall back to the status code below.
      }
      throw new AgentRequestError(
        'rejected',
        parsed.message ?? `The agent answered ${res.status}`,
        res.status,
        parsed.error,
      );
    }
    return JSON.parse(text) as T;
  }
}
