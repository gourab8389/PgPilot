import { poolerRoutesHash } from '@pg-pilot/types/agent-signing';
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
  AgentInstance,
  AgentInstanceSpec,
  AgentInstanceStatus,
  PoolerRoute,
  PoolerState,
} from '@pg-pilot/types';
import { AgentRequestError } from '../../src/agent/agent-client';

type Operation =
  | 'backup'
  | 'restore'
  | 'export'
  | 'query'
  | 'ensure'
  | 'status'
  | 'stop'
  | 'start'
  | 'delete'
  | 'capacity'
  | 'routes'
  | 'rotate';

/**
 * In-memory stand-in for the agent: same methods as AgentClient, idempotent like the real
 * agent, with switches to make operations fail.
 */
export class FakeAgentClient {
  tableResponder?: (path: string, body: unknown) => unknown;
  transferResponder?: (method: string, path: string, body: unknown) => unknown | Promise<unknown>;
  databaseBytes = 0;
  quotaReadOnly = false;
  async call<T>(_url: string, _method: string, path: string, body?: unknown): Promise<T> {
    if (this.unreachable) throw new AgentRequestError('unreachable', 'The agent is not reachable');
    if (path.includes('/tables/') && this.tableResponder)
      return this.tableResponder(path, body) as T;
    if (path.includes('/transfer/') && this.transferResponder)
      return (await this.transferResponder(_method, path, body)) as T;
    if (path.endsWith('/quota/free-space'))
      return {
        databaseBytes: this.databaseBytes,
        action: (body as { action: string }).action,
      } as T;
    if (path.endsWith('/quota/usage')) return { databaseBytes: this.databaseBytes } as T;
    if (path.endsWith('/quota/insights')) return {
      tables: [], suggestions: [], warnings: [], measuredAt: new Date().toISOString(),
    } as T;
    if (path.endsWith('/quota/enforce')) {
      this.quotaReadOnly = (body as { readOnly?: boolean })?.readOnly ?? false;
      return { readOnly: this.quotaReadOnly } as T;
    }
    throw new Error('Unknown fake agent operation');
  }

  readonly instances = new Map<string, { spec: AgentInstanceSpec; status: AgentInstanceStatus }>();
  readonly calls: { op: Operation; id?: string }[] = [];
  /** Number of upcoming calls of each operation that fail with an agent error. */
  readonly failures: Partial<Record<Operation, number>> = {};
  unreachable = false;
  /** Routes the fake pooler currently serves (null until the first PUT, as after a restart). */
  routes: PoolerRoute[] | null = null;
  /** Query requests received, with the credentials the API sent. */
  readonly queryCalls: { id: string; request: AgentQueryRequest }[] = [];
  readonly cancelCalls: { id: string; queryId: string; role: string }[] = [];
  readonly introspectCalls: { id: string; request: AgentIntrospectRequest }[] = [];
  /** What the next queries answer. Tests replace it; a function can inspect the request. */
  queryResponder: (request: AgentQueryRequest) => AgentQueryResponse | Promise<AgentQueryResponse> =
    () => okResponse();
  introspectResponder: (request: AgentIntrospectRequest) => AgentIntrospectResponse = (request) =>
    request.kind === 'tableData'
      ? {
          kind: 'tableData',
          data: {
            columns: [{ name: 'id', type: 'integer' }],
            rows: [[1]],
            offset: request.offset ?? 0,
            limit: request.limit ?? 100,
            hasMore: false,
            orderBy: ['id'],
            truncated: false,
          },
        }
      : request.kind === 'tables'
        ? { kind: 'tables', tables: [] }
        : {
            kind: 'catalog',
            catalog: {
              schemas: [],
              tables: [],
              views: [],
              functions: [],
              enums: [],
              extensions: [],
            },
          };
  /** Operations the fake agent knows, by id (backups, exports, restores). */
  readonly operations = new Map<string, AgentOperation>();
  readonly backupCalls: { id: string; request: AgentBackupRequest }[] = [];
  readonly restoreCalls: { id: string; request: AgentRestoreRequest }[] = [];
  readonly exportCalls: { id: string; request: AgentExportRequest }[] = [];
  /** Tests write the encrypted object a real agent would have uploaded. */
  onBackup?: (
    request: AgentBackupRequest,
  ) => Promise<{ sizeBytes: number; checksumSha256: string }>;
  onExport?: (
    request: AgentExportRequest,
  ) => Promise<{ sizeBytes: number; checksumSha256: string }>;
  /** What the next started operations end with; tests set it to fail or to stay running. */
  outcome: 'completed' | 'failed' | 'running' = 'completed';
  failure = { error: 'Simulated failure', errorCode: undefined as string | undefined };
  /** Passwords set through rotate-password, by instance id. */
  readonly rotated = new Map<string, string>();

  /** Simulates an agent restart: the pooler forgets its routes. */
  restart(): void {
    this.routes = null;
  }

  private maybeFail(op: Operation, id?: string): void {
    this.calls.push({ op, id });
    if (this.unreachable) throw new AgentRequestError('unreachable', 'The agent is not reachable');
    const remaining = this.failures[op] ?? 0;
    if (remaining > 0) {
      this.failures[op] = remaining - 1;
      throw new AgentRequestError('rejected', `Simulated ${op} failure`, 502, 'provision_failed');
    }
  }

  private describe(id: string): AgentInstance {
    const instance = this.instances.get(id);
    if (!instance) return { status: 'MISSING' };
    return {
      status: instance.status,
      kind: instance.spec.kind,
      host: '127.0.0.1',
      port: 55_432,
      containerName: `spernix-pg-${id}`,
      volumeName: instance.spec.kind === 'DEDICATED_CONTAINER' ? `spernix-pg-${id}-data` : null,
    };
  }

  async ensureInstance(_url: string, id: string, spec: AgentInstanceSpec) {
    this.maybeFail('ensure', id);
    this.instances.set(id, { spec, status: 'RUNNING' });
    return this.describe(id);
  }

  async getInstance(_url: string, id: string) {
    this.maybeFail('status', id);
    return this.describe(id);
  }

  async stopInstance(_url: string, id: string) {
    this.maybeFail('stop', id);
    const instance = this.instances.get(id);
    if (!instance) throw new AgentRequestError('rejected', 'Instance not found', 404, 'not_found');
    instance.status = 'STOPPED';
    return this.describe(id);
  }

  async startInstance(_url: string, id: string) {
    this.maybeFail('start', id);
    const instance = this.instances.get(id);
    if (!instance) throw new AgentRequestError('rejected', 'Instance not found', 404, 'not_found');
    instance.status = 'RUNNING';
    return this.describe(id);
  }

  async deleteInstance(_url: string, id: string): Promise<AgentInstance> {
    this.maybeFail('delete', id);
    this.instances.delete(id);
    return { status: 'MISSING' };
  }

  async rotatePassword(_url: string, id: string, password: string) {
    this.maybeFail('rotate', id);
    if (!this.instances.has(id)) {
      throw new AgentRequestError('rejected', 'Instance not found', 404, 'not_found');
    }
    this.rotated.set(id, password);
    return { rotated: true as const };
  }

  async applyPoolerRoutes(_url: string, routes: PoolerRoute[]) {
    this.maybeFail('routes');
    const changed =
      this.routes === null || poolerRoutesHash(this.routes) !== poolerRoutesHash(routes);
    this.routes = routes;
    return { routesHash: poolerRoutesHash(routes), changed };
  }

  async poolerState(): Promise<PoolerState> {
    this.maybeFail('routes');
    return {
      routesHash: this.routes ? poolerRoutesHash(this.routes) : null,
      routeCount: this.routes?.length ?? 0,
      containers: [],
    };
  }

  async runQuery(_url: string, id: string, request: AgentQueryRequest) {
    this.maybeFail('query', id);
    this.queryCalls.push({ id, request });
    return this.queryResponder(request);
  }

  async cancelQuery(_url: string, id: string, queryId: string, role: string) {
    this.cancelCalls.push({ id, queryId, role });
    return { cancelled: true };
  }

  async introspect(_url: string, id: string, request: AgentIntrospectRequest) {
    this.maybeFail('query', id);
    this.introspectCalls.push({ id, request });
    return this.introspectResponder(request);
  }

  private async finish(
    id: string,
    kind: AgentOperation['kind'],
    produce?: () => Promise<{ sizeBytes: number; checksumSha256: string }>,
  ): Promise<AgentOperation> {
    if (this.outcome === 'running') {
      const running: AgentOperation = { id, kind, status: 'running', progress: 'Working' };
      this.operations.set(id, running);
      return running;
    }
    if (this.outcome === 'failed') {
      const failed: AgentOperation = {
        id,
        kind,
        status: 'failed',
        progress: 'Done',
        error: this.failure.error,
        errorCode: this.failure.errorCode,
      };
      this.operations.set(id, failed);
      return failed;
    }
    const made = produce ? await produce() : { sizeBytes: 1234, checksumSha256: 'a'.repeat(64) };
    const done: AgentOperation = {
      id,
      kind,
      status: 'completed',
      progress: 'Done',
      encryptionKeyId: 'v1',
      ...made,
    };
    this.operations.set(id, done);
    return done;
  }

  async startBackup(_url: string, id: string, request: AgentBackupRequest) {
    this.maybeFail('backup', id);
    this.backupCalls.push({ id, request });
    return this.finish(
      request.backupId,
      'backup',
      this.onBackup && (() => this.onBackup!(request)),
    );
  }

  async startRestore(_url: string, id: string, request: AgentRestoreRequest) {
    this.maybeFail('restore', id);
    this.restoreCalls.push({ id, request });
    return this.finish(`restore-${id}`, 'restore');
  }

  async startExport(_url: string, id: string, request: AgentExportRequest) {
    this.maybeFail('export', id);
    this.exportCalls.push({ id, request });
    return this.finish(
      request.exportId,
      'export',
      this.onExport && (() => this.onExport!(request)),
    );
  }

  async operation(_url: string, operationId: string) {
    const operation = this.operations.get(operationId);
    if (!operation)
      throw new AgentRequestError('rejected', 'Operation not found', 404, 'not_found');
    return operation;
  }

  async capacity(): Promise<AgentCapacity> {
    this.maybeFail('capacity');
    return { dockerReachable: true, containersRunning: this.instances.size, portsFree: 900 };
  }
}

export function okResponse(overrides: Partial<AgentQueryResponse> = {}): AgentQueryResponse {
  return {
    status: 'ok',
    statements: [
      {
        index: 0,
        command: 'SELECT',
        rowCount: 1,
        columns: [{ name: 'n', type: 'integer' }],
        rows: [[1]],
        truncated: false,
        durationMs: 2,
      },
    ],
    error: null,
    notices: [],
    truncated: false,
    durationMs: 3,
    ...overrides,
  };
}
