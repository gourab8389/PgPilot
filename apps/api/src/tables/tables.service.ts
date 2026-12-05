import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  validateEditorInput,
  type AuditAction,
  type EditorApplyInput,
  type EditorApplyResult,
  type EditorImportOptions,
  type EditorImportResult,
  type EditorSession,
  type EditorStructureInput,
  type EditorStructurePlan,
} from '@pg-pilot/types';
import { Redis } from 'ioredis';
import { AgentClient, AgentRequestError } from '../agent/agent-client';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import { Prisma, ProjectStatus } from '../generated/prisma/client';
import type { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { findProject } from '../projects/project-lookup';
import { REDIS } from '../redis/redis.module';
import { SecretBox } from '../secrets/secret-box';

@Injectable()
export class TablesService {
  private readonly logger = new Logger(TablesService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBox,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  validate(action: string, input: unknown) {
    try {
      validateEditorInput(action, input);
    } catch {
      throw new BadRequestException('Invalid table editor request');
    }
  }
  async project(orgId: string, ref: string, write = false) {
    const project = await this.prisma.project.findFirst({
      where: findProject(orgId, ref),
      include: { instance: { include: { node: true } } },
    });
    if (!project) throw new NotFoundException('Project not found');
    if (project.status !== ProjectStatus.ACTIVE || !project.instance)
      throw new ConflictException('The Table Editor requires an active project');
    if (write && project.quotaReadOnly)
      throw new ConflictException('Database quota reached; the project is read-only');
    return project;
  }
  async managed<T>(
    org: OrgContext,
    userId: string,
    ref: string,
    write: boolean,
    work: (node: string, id: string, session: EditorSession) => Promise<T>,
    queryId?: string,
  ): Promise<T> {
    const project = await this.project(org.id, ref, write);
    const instance = project.instance!;
    const session: EditorSession = {
      mode: write ? 'write' : 'read',
      timeoutMs: 60000,
      maxRows: 10000,
      maxBytes: 5 * 1024 ** 2,
      queryId: queryId ?? randomUUID(),
      database: instance.databaseName,
      role: instance.roleName,
      password: this.secrets.open(
        { ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId },
        project.id,
      ),
    };
    const key = `query:running:${session.queryId}`;
    const claimed = await this.redis.set(key, `${project.id}:${userId}`, 'EX', 120, 'NX');
    if (claimed !== 'OK') throw new ConflictException('This operation id is already in use');
    try {
      return await work(instance.node.agentUrl, instance.id, session);
    } catch (error) {
      if (error instanceof AgentRequestError)
        throw new HttpException(
          error.message,
          error.status && error.status >= 400 && error.status < 500 ? error.status : 502,
        );
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('The database host failed to answer');
    } finally {
      await this.redis.del(key).catch(() => undefined);
    }
  }
  call<T>(
    org: OrgContext,
    userId: string,
    ref: string,
    action: string,
    input: unknown,
    write = false,
  ): Promise<T> {
    this.validate(action, input);
    return this.managed(
      org,
      userId,
      ref,
      write,
      (node, id, session) =>
        this.agent.call<T>(
          node,
          'POST',
          `/v1/instances/${id}/tables/${['page', 'apply', 'lookup'].includes(action) ? `rows/${action}` : action}`,
          { session, input },
          80000,
        ),
      (input as { queryId?: string }).queryId,
    );
  }
  private async record(
    org: OrgContext,
    userId: string,
    ref: string,
    ctx: RequestContext,
    action: AuditAction,
    table: string,
    operation: string,
    count: number,
  ) {
    try {
      const project = await this.prisma.project.findFirst({
        where: { ...findProject(org.id, ref), deletedAt: undefined },
        select: { id: true },
      });
      if (!project) {
        this.logger.warn('Table audit project is no longer available');
        return;
      }
      await this.audit.record({
        organizationId: org.id,
        actorUserId: userId,
        action,
        targetType: 'project',
        targetId: project.id,
        metadata: { table, operation, count },
        ctx,
      });
    } catch {
      this.logger.warn('Table audit could not be recorded');
    }
  }
  async apply(
    org: OrgContext,
    userId: string,
    ref: string,
    input: EditorApplyInput,
    ctx: RequestContext,
  ) {
    const result = await this.call<EditorApplyResult>(org, userId, ref, 'apply', input, true);
    await this.record(
      org,
      userId,
      ref,
      ctx,
      'table.rows_changed',
      `${input.schema}.${input.table}`,
      'apply',
      result.count,
    );
    return result;
  }
  async structure(
    org: OrgContext,
    userId: string,
    ref: string,
    input: EditorStructureInput,
    ctx: RequestContext,
  ) {
    this.validate('structure/apply', input);
    const project = await this.project(org.id, ref, true);
    const plan = await this.call<EditorStructurePlan>(org, userId, ref, 'structure/preview', input);
    if (plan.hash !== input.previewHash)
      throw new ConflictException('Schema changed or preview expired; preview again');
    if (plan.confirmations.some((name) => !input.confirmations?.includes(name)))
      throw new BadRequestException('Type each table or column name to confirm its removal');
    const summary = input.operations
      .map((operation) => `${operation.kind} ${operation.schema}.${operation.table}`)
      .join('; ');
    let success = false,
      errorCode: string | null = null;
    try {
      const result = await this.call<EditorStructurePlan>(
        org,
        userId,
        ref,
        'structure/apply',
        input,
        true,
      );
      success = true;
      for (const operation of input.operations)
        await this.record(
          org,
          userId,
          ref,
          ctx,
          operation.kind === 'createTable'
            ? 'table.created'
            : operation.kind === 'dropTable'
              ? 'table.dropped'
              : 'table.altered',
          `${operation.schema}.${operation.table}`,
          operation.kind,
          1,
        );
      return result;
    } catch (error) {
      errorCode = 'schema_change_failed';
      throw error;
    } finally {
      await this.prisma.schemaChange.create({
        data: {
          projectId: project.id,
          actorId: userId,
          summary,
          sqlText: plan.sql.join(';\n') + ';',
          success,
          errorCode,
        },
      });
    }
  }
  async import(
    org: OrgContext,
    userId: string,
    ref: string,
    input: EditorImportOptions,
    source: AsyncIterable<Uint8Array>,
    dryRun: boolean,
    ctx: RequestContext,
  ) {
    this.validate('import', input);
    const result = await this.managed(
      org,
      userId,
      ref,
      true,
      (node, id, session) =>
        this.agent.tableImport<EditorImportResult>(
          node,
          `/v1/instances/${id}/tables/import/${dryRun ? 'validate' : 'run'}`,
          { session, input },
          source,
        ),
      input.queryId,
    );
    if (!dryRun && result.valid)
      await this.record(
        org,
        userId,
        ref,
        ctx,
        'table.imported',
        `${input.schema}.${input.table}`,
        'import',
        result.applied,
      );
    return result;
  }
  async history(org: OrgContext, ref: string) {
    const project = await this.project(org.id, ref);
    return this.prisma.schemaChange.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { actor: { select: { id: true, name: true } } },
    });
  }
  async *migration(org: OrgContext, ref: string) {
    const project = await this.project(org.id, ref);
    let cursor: string | undefined;
    for (;;) {
      const changes = await this.prisma.schemaChange.findMany({
        where: { projectId: project.id, ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: 'asc' },
        take: 100,
      });
      if (!changes.length) return;
      for (const change of changes) yield change;
      cursor = changes.at(-1)!.id;
    }
  }
  async views(org: OrgContext, userId: string, ref: string) {
    const project = await this.project(org.id, ref);
    return this.prisma.tableView.findMany({
      where: { projectId: project.id, userId },
      orderBy: { name: 'asc' },
      take: 200,
    });
  }
  async saveView(org: OrgContext, userId: string, ref: string, input: unknown) {
    if (!input || typeof input !== 'object') throw new BadRequestException('Invalid view');
    const value = input as {
      schemaName: string;
      tableName: string;
      name: string;
      settings: unknown;
    };
    if (
      Object.keys(value).some(
        (key) => !['schemaName', 'tableName', 'name', 'settings'].includes(key),
      ) ||
      [value.schemaName, value.tableName, value.name].some(
        (name) => typeof name !== 'string' || !name.length || name.length > 63,
      ) ||
      JSON.stringify(value.settings ?? null).length > 65536
    )
      throw new BadRequestException('Invalid view');
    const project = await this.project(org.id, ref);
    const where = {
      projectId: project.id,
      userId,
      schemaName: value.schemaName,
      tableName: value.tableName,
      name: value.name,
    };
    const settings = (value.settings ?? {}) as Prisma.InputJsonValue;
    return this.prisma.tableView.upsert({
      where: { projectId_userId_schemaName_tableName_name: where },
      create: { ...where, settings },
      update: { settings },
    });
  }
  async deleteView(org: OrgContext, userId: string, ref: string, id: string) {
    const project = await this.project(org.id, ref);
    const result = await this.prisma.tableView.deleteMany({
      where: { id, projectId: project.id, userId },
    });
    if (!result.count) throw new NotFoundException('View not found');
  }
  async exported(
    org: OrgContext,
    userId: string,
    ref: string,
    ctx: RequestContext,
    table: string,
    count: number,
  ) {
    await this.record(org, userId, ref, ctx, 'table.exported', table, 'export', count);
  }
}
