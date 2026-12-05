import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DATA_API_LIMITS, REALTIME_LIMITS } from '@pg-pilot/types';
import { Redis } from 'ioredis';
import { AuditService, type AuditAction } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import type { Env } from '../config/env.schema';
import { DataApiStatus, Prisma, ProjectStatus, RealtimeStatus } from '../generated/prisma/client';
import type { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { findProject } from '../projects/project-lookup';
import { setDataApiHooks } from '../provisioning/project-dataapi-hook';
import { REDIS } from '../redis/redis.module';
import { SecretBox } from '../secrets/secret-box';
import { DataApiAgent } from './dataapi-agent';
import {
  DataApiDto,
  RealtimeDto,
  RealtimeUsageDto,
  SetGrantsDto,
  SetRealtimeTablesDto,
  TableGrantsDto,
  UpdateDataApiDto,
} from './dto/dataapi.dto';

const withInstance = { instance: { include: { node: true } } } as const;
type ProjectWithInstance = Prisma.ProjectGetPayload<{ include: typeof withInstance }>;

const secretContext = (projectId: string) => `dataapi:${projectId}`;
const RESERVED_SCHEMAS = new Set(['information_schema', 'auth', 'spx_realtime']);

/**
 * Desired state of the Data API and Realtime of a project. The API records intent and asks the
 * agent to make it so; the gateway is the only public door to what runs.
 */
@Injectable()
export class DataApiService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DataApiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: DataApiAgent,
    private readonly secrets: SecretBox,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  onModuleInit(): void {
    setDataApiHooks({
      cleanup: (projectId) => this.cleanup(projectId),
      reconcile: () => this.reconcile(),
      schemaChanged: (projectId) => this.schemaChanged(projectId),
    });
  }
  onModuleDestroy(): void {
    setDataApiHooks(null);
  }

  // --- helpers -----------------------------------------------------------------------------------------

  private async project(orgId: string, ref: string): Promise<ProjectWithInstance> {
    const project = await this.prisma.project.findFirst({
      where: findProject(orgId, ref),
      include: withInstance,
    });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  private async active(orgId: string, ref: string) {
    const project = await this.project(orgId, ref);
    if (project.status !== ProjectStatus.ACTIVE || !project.instance) {
      throw new ConflictException('The Data API needs an active project');
    }
    return { project, instance: project.instance, agentUrl: project.instance.node.agentUrl };
  }

  private urls(ref: string) {
    const gateway = this.config.get('GATEWAY_PUBLIC_URL', { infer: true }).replace(/\/$/, '');
    const domain = this.config.get('GATEWAY_BASE_DOMAIN', { infer: true });
    return { url: `https://${ref}.${domain}`, devUrl: `${gateway}/p/${ref}` };
  }

  private async settings(projectId: string) {
    return this.prisma.projectDataApi.upsert({
      where: { projectId },
      create: { projectId },
      update: {},
    });
  }

  private async realtimeRow(projectId: string) {
    return this.prisma.projectRealtime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  }

  private toDto(
    ref: string,
    row: Prisma.ProjectDataApiGetPayload<object>,
    live?: { status: DataApiStatus; message?: string | null },
  ): DataApiDto {
    const urls = this.urls(ref);
    return {
      enabled: row.enabled,
      status: live?.status ?? row.status,
      statusMessage: live ? (live.message ?? null) : row.statusMessage,
      exposedSchemas: row.exposedSchemas,
      maxRows: row.maxRows,
      corsOrigins: row.corsOrigins,
      url: urls.url,
      devUrl: urls.devUrl,
      lastRequestAt: row.lastRequestAt,
      idleMinutes: DATA_API_LIMITS.idleMinutes,
      exampleCurl: `curl '${urls.url}/rest/v1/<table>?select=*' \\\n  -H "apikey: <your-anon-key>" \\\n  -H "Authorization: Bearer <your-anon-key>"`,
    };
  }

  private async record(
    action: AuditAction,
    org: OrgContext,
    userId: string,
    project: { id: string; ref: string; name: string },
    ctx: RequestContext,
    extra: Record<string, string | number | boolean | null> = {},
  ) {
    await this.audit.record({
      action,
      actorUserId: userId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: { projectId: project.id, name: project.name, ref: project.ref, ...extra },
      ctx,
    });
    // The gateway rereads this project's settings at once.
    await this.redis.publish('gw:invalidate', project.ref).catch(() => undefined);
  }

  private sealedSecret(row: { internalSecretCiphertext: string | null; internalSecretKeyId: string | null }, projectId: string): string | null {
    return row.internalSecretCiphertext && row.internalSecretKeyId
      ? this.secrets.open({ ciphertext: row.internalSecretCiphertext, keyId: row.internalSecretKeyId }, secretContext(projectId))
      : null;
  }

  /** Asks the agent to run PostgREST with the stored settings. */
  private async applyToAgent(
    project: ProjectWithInstance,
    row: Prisma.ProjectDataApiGetPayload<object>,
  ): Promise<{ status: DataApiStatus; message: string | null }> {
    const secret = this.sealedSecret(row, project.id);
    if (!secret || !project.instance) return { status: DataApiStatus.FAILED, message: 'Missing internal secret' };
    const live = await this.agent.ensure(project.instance.node.agentUrl, project.instance.id, {
      exposedSchemas: row.exposedSchemas,
      maxRows: row.maxRows,
      tier: project.tier,
      internalSecret: secret,
    });
    return { status: live.status as DataApiStatus, message: live.statusMessage };
  }

  // --- Data API --------------------------------------------------------------------------------------------

  async get(orgId: string, ref: string): Promise<DataApiDto> {
    const project = await this.project(orgId, ref);
    const row = await this.settings(project.id);
    if (!row.enabled || !project.instance || project.status !== ProjectStatus.ACTIVE) return this.toDto(project.ref, row);
    try {
      const live = await this.agent.status(project.instance.node.agentUrl, project.instance.id);
      return this.toDto(project.ref, row, { status: live.status as DataApiStatus, message: live.statusMessage });
    } catch {
      return this.toDto(project.ref, row, { status: DataApiStatus.FAILED, message: 'The database host is not reachable' });
    }
  }

  async enable(org: OrgContext, userId: string, ref: string, ctx: RequestContext): Promise<DataApiDto> {
    const { project } = await this.active(org.id, ref);
    let row = await this.settings(project.id);
    if (!row.internalSecretCiphertext) {
      const sealed = this.secrets.seal(randomBytes(32).toString('base64url'), secretContext(project.id));
      row = await this.prisma.projectDataApi.update({
        where: { projectId: project.id },
        data: { internalSecretCiphertext: sealed.ciphertext, internalSecretKeyId: sealed.keyId },
      });
    }
    row = await this.prisma.projectDataApi.update({
      where: { projectId: project.id },
      data: { enabled: true, status: DataApiStatus.STARTING, statusMessage: null },
    });
    const applied = await this.applyToAgent(project, row).catch((error: Error) => ({
      status: DataApiStatus.FAILED,
      message: `Could not start: ${error.message}`.slice(0, 200),
    }));
    row = await this.prisma.projectDataApi.update({
      where: { projectId: project.id },
      data: { status: applied.status, statusMessage: applied.message },
    });
    await this.record('dataapi.enabled', org, userId, project, ctx);
    return this.toDto(project.ref, row);
  }

  async disable(org: OrgContext, userId: string, ref: string, ctx: RequestContext): Promise<DataApiDto> {
    const { project, instance, agentUrl } = await this.active(org.id, ref);
    await this.agent.remove(agentUrl, instance.id, false);
    const row = await this.prisma.projectDataApi.upsert({
      where: { projectId: project.id },
      create: { projectId: project.id, status: DataApiStatus.DISABLED },
      update: { enabled: false, status: DataApiStatus.DISABLED, statusMessage: null },
    });
    await this.record('dataapi.disabled', org, userId, project, ctx);
    return this.toDto(project.ref, row);
  }

  async update(
    org: OrgContext,
    userId: string,
    ref: string,
    dto: UpdateDataApiDto,
    ctx: RequestContext,
  ): Promise<DataApiDto> {
    const project = await this.project(org.id, ref);
    if (dto.exposedSchemas) {
      for (const schema of dto.exposedSchemas) {
        if (schema.startsWith('pg_') || RESERVED_SCHEMAS.has(schema)) {
          throw new BadRequestException(`The schema "${schema}" cannot be exposed`);
        }
      }
      if (dto.exposedSchemas.length === 0) throw new BadRequestException('Expose at least one schema');
    }
    const current = await this.settings(project.id);
    let row = await this.prisma.projectDataApi.update({
      where: { projectId: project.id },
      data: {
        ...(dto.exposedSchemas ? { exposedSchemas: dto.exposedSchemas } : {}),
        ...(dto.maxRows !== undefined ? { maxRows: dto.maxRows } : {}),
        ...(dto.corsOrigins ? { corsOrigins: dto.corsOrigins } : {}),
      },
    });
    // CORS is read by the gateway; schemas and max rows change PostgREST's configuration.
    const needsRestart =
      current.enabled &&
      (dto.exposedSchemas !== undefined || dto.maxRows !== undefined) &&
      project.status === ProjectStatus.ACTIVE;
    if (needsRestart) {
      const applied = await this.applyToAgent(project, row).catch((error: Error) => ({
        status: DataApiStatus.FAILED,
        message: `Could not apply: ${error.message}`.slice(0, 200),
      }));
      row = await this.prisma.projectDataApi.update({
        where: { projectId: project.id },
        data: { status: applied.status, statusMessage: applied.message },
      });
    }
    await this.record('dataapi.settings_updated', org, userId, project, ctx, {
      exposedSchemas: row.exposedSchemas.join(','),
      maxRows: row.maxRows,
      corsOrigins: row.corsOrigins.length,
    });
    return this.toDto(project.ref, row);
  }

  async tables(orgId: string, ref: string): Promise<TableGrantsDto[]> {
    const { project, instance, agentUrl } = await this.active(orgId, ref);
    const row = await this.settings(project.id);
    const list = await this.agent.tables(agentUrl, instance.id, row.exposedSchemas);
    return list.map((table) => ({
      ...table,
      exposedWithoutRls: !table.rlsEnabled && (table.anon.length > 0 || table.authenticated.length > 0),
    }));
  }

  async setGrants(
    orgId: string,
    ref: string,
    schema: string,
    table: string,
    dto: SetGrantsDto,
  ): Promise<void> {
    const { project, instance, agentUrl } = await this.active(orgId, ref);
    const row = await this.settings(project.id);
    if (!row.exposedSchemas.includes(schema)) throw new BadRequestException('The schema is not exposed');
    if (!row.enabled) throw new ConflictException('Enable the Data API first');
    await this.agent.setGrants(agentUrl, instance.id, {
      schemas: row.exposedSchemas,
      schema,
      table,
      role: dto.role,
      operations: dto.operations,
    });
  }

  /** Turns row level security on. The caller has already confirmed in the dialog (see the DTO). */
  async enableRls(
    org: OrgContext,
    userId: string,
    ref: string,
    schema: string,
    table: string,
    ctx: RequestContext,
  ): Promise<void> {
    const { project, instance, agentUrl } = await this.active(org.id, ref);
    const row = await this.settings(project.id);
    if (!row.enabled) throw new ConflictException('Enable the Data API first');
    if (!row.exposedSchemas.includes(schema)) throw new BadRequestException('The schema is not exposed');
    await this.agent.enableRls(agentUrl, instance.id, { schemas: row.exposedSchemas, schema, table });
    await this.record('dataapi.settings_updated', org, userId, project, ctx, { rlsEnabledOn: `${schema}.${table}` });
  }

  async reload(orgId: string, ref: string): Promise<void> {
    const { instance, agentUrl } = await this.active(orgId, ref);
    await this.agent.reload(agentUrl, instance.id);
  }

  // --- Realtime ----------------------------------------------------------------------------------------------

  private realtimeDto(
    tier: 'STARTER' | 'DEDICATED',
    row: Prisma.ProjectRealtimeGetPayload<object>,
  ): RealtimeDto {
    return {
      enabled: row.enabled,
      status: row.status,
      statusMessage: row.statusMessage,
      publishedTables: row.publishedTables,
      maxTables: REALTIME_LIMITS[tier].tables,
      maxConnections: REALTIME_LIMITS[tier].connections,
    };
  }

  async realtime(orgId: string, ref: string): Promise<RealtimeDto> {
    const project = await this.project(orgId, ref);
    return this.realtimeDto(project.tier, await this.realtimeRow(project.id));
  }

  async enableRealtime(org: OrgContext, userId: string, ref: string, ctx: RequestContext): Promise<RealtimeDto> {
    const { project, instance, agentUrl } = await this.active(org.id, ref);
    const current = await this.realtimeRow(project.id);
    // Creates the notify function; tables are added with setRealtimeTables.
    await this.agent.realtimeSetTables(agentUrl, instance.id, current.publishedTables);
    const row = await this.prisma.projectRealtime.update({
      where: { projectId: project.id },
      data: { enabled: true, status: RealtimeStatus.RUNNING, statusMessage: null },
    });
    await this.record('realtime.enabled', org, userId, project, ctx);
    return this.realtimeDto(project.tier, row);
  }

  async disableRealtime(org: OrgContext, userId: string, ref: string, ctx: RequestContext): Promise<RealtimeDto> {
    const { project, instance, agentUrl } = await this.active(org.id, ref);
    await this.agent.realtimeDisable(agentUrl, instance.id);
    const row = await this.prisma.projectRealtime.update({
      where: { projectId: project.id },
      data: { enabled: false, status: RealtimeStatus.DISABLED, statusMessage: null, publishedTables: [] },
    }).catch(async () => this.realtimeRow(project.id));
    await this.record('realtime.disabled', org, userId, project, ctx);
    return this.realtimeDto(project.tier, row);
  }

  async setRealtimeTables(
    org: OrgContext,
    userId: string,
    ref: string,
    dto: SetRealtimeTablesDto,
    ctx: RequestContext,
  ): Promise<RealtimeDto> {
    const { project, instance, agentUrl } = await this.active(org.id, ref);
    const limits = REALTIME_LIMITS[project.tier];
    if (dto.tables.length > limits.tables) {
      throw new ConflictException(`This plan allows ${limits.tables} realtime tables`);
    }
    const current = await this.realtimeRow(project.id);
    if (!current.enabled) throw new ConflictException('Enable Realtime first');
    const applied = await this.agent.realtimeSetTables(agentUrl, instance.id, dto.tables);
    const row = await this.prisma.projectRealtime.update({
      where: { projectId: project.id },
      data: { publishedTables: applied.tables },
    });
    await this.record('realtime.tables_updated', org, userId, project, ctx, { tables: applied.tables.length });
    return this.realtimeDto(project.tier, row);
  }

  async realtimeUsage(orgId: string, ref: string): Promise<RealtimeUsageDto> {
    const { project, instance, agentUrl } = await this.active(orgId, ref);
    const row = await this.realtimeRow(project.id);
    const limits = REALTIME_LIMITS[project.tier];
    const connections = Number(await this.redis.get(`gw:conns:${project.ref}`).catch(() => 0)) || 0;
    let listening = false;
    if (row.enabled) {
      listening = await this.agent.realtimeStatus(agentUrl, instance.id).then((s) => s.listening).catch(() => false);
    }
    return {
      connections,
      maxConnections: limits.connections,
      tables: row.publishedTables.length,
      maxTables: limits.tables,
      slotLagBytes: 0,
      listening,
    };
  }

  // --- project lifecycle hooks ---------------------------------------------------------------------------------

  /** Project deletion: everything goes, roles included. Throws so the deletion retries. */
  private async cleanup(projectId: string): Promise<void> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, include: withInstance });
    if (!project?.instance) return;
    const url = project.instance.node.agentUrl;
    await this.agent.realtimeDisable(url, project.instance.id).catch((error) => {
      if (!/not found|Instance not found/i.test(String(error.message))) throw error;
    });
    await this.agent.remove(url, project.instance.id, true);
    await this.prisma.projectDataApi.updateMany({
      where: { projectId },
      data: { enabled: false, status: DataApiStatus.DISABLED },
    });
    await this.prisma.projectRealtime.updateMany({
      where: { projectId },
      data: { enabled: false, status: RealtimeStatus.DISABLED, publishedTables: [] },
    });
  }

  /**
   * Every minute: a Data API that should run but whose container is gone (host rebuilt, a manual
   * removal) is started again; the status in the database follows what the agent reports.
   */
  private async reconcile(): Promise<void> {
    const rows = await this.prisma.projectDataApi.findMany({
      where: { enabled: true, project: { status: ProjectStatus.ACTIVE, deletedAt: null } },
      include: { project: { include: withInstance } },
    });
    for (const row of rows) {
      const project = row.project;
      if (!project.instance) continue;
      try {
        let live = await this.agent.status(project.instance.node.agentUrl, project.instance.id);
        if (live.status === 'DISABLED') {
          const applied = await this.applyToAgent(project, row);
          live = { status: applied.status, port: null, statusMessage: applied.message };
        }
        if (live.status !== row.status || (live.statusMessage ?? null) !== row.statusMessage) {
          await this.prisma.projectDataApi.update({
            where: { projectId: project.id },
            data: { status: live.status as DataApiStatus, statusMessage: live.statusMessage },
          });
        }
      } catch (error) {
        this.logger.warn(`Data API check of project ${project.id} failed: ${(error as Error).name}`);
      }
    }
  }

  private async schemaChanged(projectId: string): Promise<void> {
    const row = await this.prisma.projectDataApi.findUnique({
      where: { projectId },
      include: { project: { include: withInstance } },
    });
    if (!row?.enabled || !row.project.instance) return;
    await this.agent.reload(row.project.instance.node.agentUrl, row.project.instance.id).catch(() => undefined);
  }
}
