import { createHash, randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  QUERY_ID_PATTERN,
  QUERY_LIMITS,
  requiresConfirmation,
  roleHasPermission,
  statementKeyword,
  statementKeywordAt,
  type AgentIntrospectRequest,
  type AgentIntrospectResponse,
  type AgentQueryResponse,
  type QueryRunResponse,
  type SchemaCatalog,
  type TableDataResult,
  type TableInfo,
} from '@pg-pilot/types';
import { Redis } from 'ioredis';
import { AgentClient, AgentRequestError } from '../agent/agent-client';
import { runSchemaChanged } from '../provisioning/project-dataapi-hook';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import {
  ProjectStatus,
  QueryHistoryStatus,
  QueryMode as DbQueryMode,
} from '../generated/prisma/client';
import { CursorPage, toCursorPage } from '../orgs/dto/common.dto';
import type { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { findProject } from '../projects/project-lookup';
import { REDIS } from '../redis/redis.module';
import { SecretBox } from '../secrets/secret-box';
import { RunQueryDto, TableDataQueryDto } from './dto/query.dto';

const STATUS_MAP: Record<AgentQueryResponse['status'], QueryHistoryStatus> = {
  ok: QueryHistoryStatus.SUCCESS,
  error: QueryHistoryStatus.ERROR,
  cancelled: QueryHistoryStatus.CANCELLED,
  timeout: QueryHistoryStatus.TIMEOUT,
};

/** Statements that can change tables or columns (the Data API rereads its schema after them). */
const DDL_PATTERN = new RegExp(String.raw`\b(create|alter|drop)\b`, 'i');
const INSTANCE_MISSING_MESSAGE =
  'The project database instance is missing on its node, so it cannot be queried. Open the project for details and restore from a backup if one exists';
const runningKey = (queryId: string) => `query:running:${queryId}`;
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export interface QueryHistoryItem {
  id: string;
  sqlText: string;
  mode: 'read' | 'write';
  status: QueryHistoryStatus;
  durationMs: number;
  rowCount: number | null;
  errorMessage: string | null;
  createdAt: Date;
}

/**
 * Runs SQL, schema reads and table previews through the agent. This service never opens a
 * connection to a project database. SQL text is stored only in QueryHistory; logs and audit
 * entries get statement type, duration, row count and status.
 */
@Injectable()
export class QueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBox,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async execute(
    org: OrgContext,
    userId: string,
    projectRef: string,
    dto: RunQueryDto,
    ctx: RequestContext,
  ): Promise<QueryRunResponse> {
    if (dto.mode === 'write' && !roleHasPermission(org.role, 'query.write')) {
      throw new ForbiddenException('Missing permission: query.write');
    }
    const project = await this.activeProject(org.id, projectRef);
    const confirmation = requiresConfirmation(dto.sql);
    // A hint for the confirm dialog, asked before anything runs. Roles and Postgres still decide.
    if (dto.mode === 'write' && confirmation && dto.confirmed !== true) {
      return { executed: false, requiresConfirmation: true };
    }
    const instance = project.instance!;
    const queryId = dto.queryId ?? randomUUID();
    const timeoutMs = clamp(
      dto.timeoutMs ?? QUERY_LIMITS.timeoutMs.default,
      QUERY_LIMITS.timeoutMs.min,
      QUERY_LIMITS.timeoutMs.max,
    );
    const maxRows = clamp(dto.maxRows ?? QUERY_LIMITS.maxRows.default, 1, QUERY_LIMITS.maxRows.max);

    // Remember who runs the query so only they can cancel it (NX: a query id is used once).
    const claimed = await this.redis.set(
      runningKey(queryId),
      `${project.id}:${userId}`,
      'EX',
      Math.ceil(timeoutMs / 1000) + 60,
      'NX',
    );
    if (claimed !== 'OK') throw new ConflictException('This query id is already in use');

    let response: AgentQueryResponse;
    try {
      response = await this.agent.runQuery(instance.node.agentUrl, instance.id, {
        sql: dto.sql,
        mode: dto.mode,
        timeoutMs,
        maxRows,
        maxBytes: QUERY_LIMITS.maxResponseBytes,
        queryId,
        database: instance.databaseName,
        role: instance.roleName,
        password: this.password(project),
      });
    } catch (error) {
      throw this.agentFailure(error);
    } finally {
      await this.redis.del(runningKey(queryId)).catch(() => undefined);
    }

    if (
      project.quotaReadOnly &&
      response.error &&
      ['42501', '25006'].includes(response.error.code ?? '')
    ) {
      response.error.hint =
        'Storage limit reached. Inserts and updates are blocked. Increase quota, delete or truncate rows, or use Storage insights to free space. DROP is available through the structured Free space action.';
      if (statementKeywordAt(dto.sql, response.error.statementIndex ?? 0) === 'DROP')
        response.error.message =
          'Storage limit reached. Raw DROP is unavailable while guarded. Use Storage insights > Free space > Drop table, which requires the exact table name, or increase the quota.';
    }

    const rowCount = response.statements.some((s) => s.rowCount !== null)
      ? response.statements.reduce((sum, s) => sum + (s.rowCount ?? 0), 0)
      : null;
    const history = await this.prisma.queryHistory.create({
      data: {
        projectId: project.id,
        userId,
        sqlText: dto.sql,
        sqlHash: createHash('sha256').update(dto.sql).digest('hex'),
        mode: dto.mode === 'write' ? DbQueryMode.WRITE : DbQueryMode.READ,
        status: STATUS_MAP[response.status],
        durationMs: response.durationMs,
        rowCount,
        errorMessage: response.error ? response.error.message.slice(0, 2000) : null,
      },
      select: { id: true },
    });
    await this.trimHistory(project.id, userId);
    // Best effort: tables and columns may have changed, so the Data API rereads its schema.
    if (dto.mode === 'write' && response.status === 'ok' && DDL_PATTERN.test(dto.sql)) {
      void runSchemaChanged(project.id).catch(() => undefined);
    }

    // Metadata only: no SQL text, no results.
    await this.audit.record({
      action: 'project.query_executed',
      actorUserId: userId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: {
        projectId: project.id,
        name: project.name,
        ref: project.ref,
        statementType: statementKeyword(dto.sql),
        mode: dto.mode,
        status: response.status,
        durationMs: response.durationMs,
        rowCount,
      },
      ctx,
    });

    return {
      executed: true,
      queryId,
      historyId: history.id,
      status: response.status,
      statements: response.statements,
      error: response.error,
      notices: response.notices,
      truncated: response.truncated,
      durationMs: response.durationMs,
      requiresConfirmation: confirmation,
    };
  }

  async cancel(
    org: OrgContext,
    userId: string,
    projectRef: string,
    queryId: string,
  ): Promise<{ cancelled: boolean }> {
    if (!QUERY_ID_PATTERN.test(queryId)) throw new NotFoundException('Query not found');
    const project = await this.activeProject(org.id, projectRef);
    const owner = await this.redis.get(runningKey(queryId));
    if (owner !== `${project.id}:${userId}`) throw new NotFoundException('Query not found');
    const instance = project.instance!;
    try {
      return await this.agent.cancelQuery(
        instance.node.agentUrl,
        instance.id,
        queryId,
        instance.roleName,
      );
    } catch (error) {
      throw this.agentFailure(error);
    }
  }

  // --- schema ---------------------------------------------------------------------------------

  async schema(org: OrgContext, projectRef: string, showSystem: boolean): Promise<SchemaCatalog> {
    const response = await this.introspect(org, projectRef, { kind: 'catalog', showSystem });
    if (response.kind !== 'catalog') throw new BadGatewayException('Unexpected agent response');
    return response.catalog;
  }

  async table(
    org: OrgContext,
    projectRef: string,
    schema: string,
    table: string,
  ): Promise<TableInfo> {
    const response = await this.introspect(org, projectRef, {
      kind: 'tables',
      showSystem: true,
      schema,
      table,
    });
    const found = response.kind === 'tables' ? response.tables[0] : undefined;
    if (!found) throw new NotFoundException('Table not found');
    return found;
  }

  async tableData(
    org: OrgContext,
    projectRef: string,
    schema: string,
    table: string,
    query: TableDataQueryDto,
  ): Promise<TableDataResult> {
    const response = await this.introspect(org, projectRef, {
      kind: 'tableData',
      schema,
      table,
      limit: Math.min(query.limit ?? 100, QUERY_LIMITS.maxPreviewRows),
      offset: query.offset ?? 0,
      orderBy: query.orderBy,
      orderDir: query.orderDir,
    });
    if (response.kind !== 'tableData') throw new BadGatewayException('Unexpected agent response');
    return response.data;
  }

  private async introspect(
    org: OrgContext,
    projectRef: string,
    request: Pick<
      AgentIntrospectRequest,
      'kind' | 'showSystem' | 'schema' | 'table' | 'limit' | 'offset' | 'orderBy' | 'orderDir'
    >,
  ): Promise<AgentIntrospectResponse> {
    const project = await this.activeProject(org.id, projectRef);
    const instance = project.instance!;
    try {
      return await this.agent.introspect(instance.node.agentUrl, instance.id, {
        ...request,
        database: instance.databaseName,
        role: instance.roleName,
        password: this.password(project),
      });
    } catch (error) {
      throw this.agentFailure(error);
    }
  }

  // --- history ----------------------------------------------------------------------------------

  async history(
    org: OrgContext,
    userId: string,
    projectRef: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<CursorPage<QueryHistoryItem>> {
    const project = await this.project(org.id, projectRef);
    const rows = await this.prisma.queryHistory.findMany({
      where: { projectId: project.id, userId },
      orderBy: { id: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    return toCursorPage(
      rows,
      limit,
      (row) => row.id,
      (row) => ({
        id: row.id,
        sqlText: row.sqlText,
        mode: row.mode === DbQueryMode.WRITE ? 'write' : 'read',
        status: row.status,
        durationMs: row.durationMs,
        rowCount: row.rowCount,
        errorMessage: row.errorMessage,
        createdAt: row.createdAt,
      }),
    );
  }

  async deleteHistory(
    org: OrgContext,
    userId: string,
    projectRef: string,
    historyId: string,
  ): Promise<void> {
    const project = await this.project(org.id, projectRef);
    const result = await this.prisma.queryHistory.deleteMany({
      where: { id: historyId, projectId: project.id, userId },
    });
    if (result.count === 0) throw new NotFoundException('History entry not found');
  }

  async clearHistory(org: OrgContext, userId: string, projectRef: string): Promise<void> {
    const project = await this.project(org.id, projectRef);
    await this.prisma.queryHistory.deleteMany({ where: { projectId: project.id, userId } });
  }

  /** Keeps the newest QUERY_LIMITS.historyPerUser rows per user and project. */
  private async trimHistory(projectId: string, userId: string): Promise<void> {
    const keep = QUERY_LIMITS.historyPerUser;
    const boundary = await this.prisma.queryHistory.findMany({
      where: { projectId, userId },
      orderBy: { id: 'desc' },
      skip: keep - 1,
      take: 1,
      select: { id: true },
    });
    const oldest = boundary[0];
    if (!oldest) return;
    await this.prisma.queryHistory.deleteMany({
      where: { projectId, userId, id: { lt: oldest.id } },
    });
  }

  // --- shared -------------------------------------------------------------------------------------

  /** A non-deleted project of the organization (by id, ref or slug). */
  async project(orgId: string, projectRef: string) {
    const project = await this.prisma.project.findFirst({
      where: findProject(orgId, projectRef),
      select: { id: true, name: true, ref: true, status: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  private async activeProject(orgId: string, projectRef: string) {
    const project = await this.prisma.project.findFirst({
      where: findProject(orgId, projectRef),
      include: { instance: { include: { node: true } } },
    });
    if (!project) throw new NotFoundException('Project not found');
    if (project.status !== ProjectStatus.ACTIVE || !project.instance) {
      throw new ConflictException('The query editor is available once the project is active');
    }
    return project;
  }

  private password(project: {
    id: string;
    instance: { passwordCiphertext: string; passwordKeyId: string } | null;
  }): string {
    const instance = project.instance!;
    return this.secrets.open(
      { ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId },
      project.id,
    );
  }

  /** Agent messages are secret-free by contract (see AgentRequestError). */
  private agentFailure(error: unknown): Error {
    if (!(error instanceof AgentRequestError)) {
      return new BadGatewayException('The database host failed to answer');
    }
    if (error.failure === 'timeout') {
      return new GatewayTimeoutException('The database host did not answer in time');
    }
    if (error.failure === 'unreachable') {
      return new ServiceUnavailableException('The database host is not reachable');
    }
    if (error.status === HttpStatus.TOO_MANY_REQUESTS) {
      return new HttpException(error.message, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (error.status === HttpStatus.NOT_FOUND) {
      return new NotFoundException(
        error.message === 'Instance not found' ? INSTANCE_MISSING_MESSAGE : error.message,
      );
    }
    if (error.status === HttpStatus.BAD_REQUEST) return new BadRequestException(error.message);
    return new BadGatewayException(error.message);
  }
}
