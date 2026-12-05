import { Inject } from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  buildConnectionStrings,
  PROJECT_REGION_DETAILS,
  type ConnectionInfoStrings,
} from '@pg-pilot/types';
import { AgentClient, AgentRequestError } from '../agent/agent-client';
import { AuditService, type AuditAction } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import type { Env } from '../config/env.schema';
import { ProjectStatus } from '../generated/prisma/client';
import { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { PROJECT_REF_PATTERN } from '../projects/project-ref';
import { generatePassword } from '../provisioning/credentials';
import { ProjectSecretsService } from '../provisioning/project-secrets.service';
import { RouteSyncService } from '../provisioning/route-sync.service';
import { SecretBox } from '../secrets/secret-box';
import { ApiKeysDto, ConfirmProjectNameDto, ConnectionInfoDto } from './dto/credentials.dto';
import {
  peekProjectKeyClaims,
  signProjectKey,
  verifyProjectKeyToken,
  type ProjectKeyRole,
} from './project-jwt';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const include = { instance: { include: { node: true } } } as const;

/** Connection strings, database password rotation and API keys for ACTIVE projects. */
@Injectable()
export class CredentialsService {
  private readonly logger = new Logger(CredentialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly secrets: SecretBox,
    private readonly agent: AgentClient,
    private readonly routes: RouteSyncService,
    private readonly projectSecrets: ProjectSecretsService,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  // --- database connection ------------------------------------------------------------------

  async connection(org: OrgContext, ref: string): Promise<ConnectionInfoDto> {
    return this.connectionInfo(await this.activeProject(org.id, ref), false);
  }

  async revealConnection(
    org: OrgContext,
    actorId: string,
    ref: string,
    ctx: RequestContext,
  ): Promise<ConnectionInfoDto> {
    const project = await this.activeProject(org.id, ref);
    await this.record('project.credentials_revealed', org, actorId, project, ctx);
    return this.connectionInfo(project, true);
  }

  async rotatePassword(
    org: OrgContext,
    actorId: string,
    ref: string,
    dto: ConfirmProjectNameDto,
    ctx: RequestContext,
  ): Promise<ConnectionInfoDto> {
    const project = await this.activeProject(org.id, ref);
    this.confirm(project.name, dto);
    const instance = project.instance!;

    const password = generatePassword();
    // Agent first: if it fails nothing changed. Then the stored password, then the routes.
    try {
      await this.agent.rotatePassword(instance.node.agentUrl, instance.id, password);
    } catch (error) {
      // Nothing was changed. The agent's message is secret-free by contract.
      throw new BadGatewayException(
        error instanceof AgentRequestError ? error.message : 'Could not reset the password',
      );
    }
    const sealed = this.secrets.seal(password, project.id);
    await this.prisma.projectInstance.update({
      where: { id: instance.id },
      data: { passwordCiphertext: sealed.ciphertext, passwordKeyId: sealed.keyId },
    });
    await this.record('project.password_rotated', org, actorId, project, ctx);
    // The password is already changed; if the pooler cannot be reached the reconciler pushes
    // the new route within a minute.
    await this.routes.syncNode(instance.nodeId).catch((error: Error) => {
      this.logger.warn(`Route sync after password reset failed: ${error.message}`);
    });
    return this.connectionInfo(await this.activeProject(org.id, ref), false);
  }

  private connectionInfo(
    project: Awaited<ReturnType<CredentialsService['activeProject']>>,
    reveal: boolean,
  ): ConnectionInfoDto {
    const instance = project.instance!;
    const password = reveal
      ? this.secrets.open(
          { ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId },
          project.id,
        )
      : null;
    const host = this.config.get('DB_PUBLIC_HOST', { infer: true });
    const pooledPort = this.config.get('DB_POOLED_PORT', { infer: true });
    const sessionPort = this.config.get('DB_SESSION_PORT', { infer: true });
    const strings: ConnectionInfoStrings = buildConnectionStrings({
      host,
      pooledPort,
      sessionPort,
      database: instance.databaseName,
      role: instance.roleName,
      password,
    });
    return {
      host,
      pooledPort,
      sessionPort,
      database: instance.databaseName,
      role: instance.roleName,
      sslMode: 'require',
      region: PROJECT_REGION_DETAILS[project.region].label,
      passwordRevealed: reveal,
      strings,
    };
  }

  // --- API keys -----------------------------------------------------------------------------

  async apiKeys(org: OrgContext, ref: string): Promise<ApiKeysDto> {
    return this.keysResponse(await this.activeProject(org.id, ref), false);
  }

  async revealApiKeys(
    org: OrgContext,
    actorId: string,
    ref: string,
    ctx: RequestContext,
  ): Promise<ApiKeysDto> {
    const project = await this.activeProject(org.id, ref);
    await this.record('project.api_keys_revealed', org, actorId, project, ctx);
    return this.keysResponse(project, true);
  }

  async rotateApiKeys(
    org: OrgContext,
    actorId: string,
    ref: string,
    dto: ConfirmProjectNameDto,
    ctx: RequestContext,
  ): Promise<ApiKeysDto> {
    const project = await this.activeProject(org.id, ref);
    this.confirm(project.name, dto);
    await this.projectSecrets.rotate(project.id);
    // The gateway drops its cached secret at once (its short cache TTL is the fallback).
    await this.redis.publish('gw:invalidate', project.ref).catch(() => undefined);
    await this.record('project.api_keys_rotated', org, actorId, project, ctx);
    return this.keysResponse(project, false);
  }

  /**
   * Validates a project API key: signature (HS256 with that project's secret), issuer, ref,
   * role and expiry. Returns the project and role, or null. Nothing calls this yet; the Data
   * API will.
   */
  async verifyProjectKey(
    token: string,
  ): Promise<{ projectId: string; ref: string; role: ProjectKeyRole } | null> {
    const claimed = peekProjectKeyClaims(token)?.ref;
    if (typeof claimed !== 'string' || !PROJECT_REF_PATTERN.test(claimed)) return null;
    const project = await this.prisma.project.findFirst({
      where: { ref: claimed, deletedAt: null, status: ProjectStatus.ACTIVE },
      select: { id: true, ref: true },
    });
    if (!project) return null;
    const { secret } = await this.projectSecrets.ensure(project.id);
    const claims = verifyProjectKeyToken(token, secret, project.ref);
    return claims ? { projectId: project.id, ref: project.ref, role: claims.role } : null;
  }

  private async keysResponse(
    project: { id: string; ref: string },
    revealServiceRole: boolean,
  ): Promise<ApiKeysDto> {
    const { secret, issuedAt } = await this.projectSecrets.ensure(project.id);
    const anon = signProjectKey(secret, { ref: project.ref, role: 'anon', iat: issuedAt });
    const serviceRole = signProjectKey(secret, {
      ref: project.ref,
      role: 'service_role',
      iat: issuedAt,
    });
    return {
      projectUrl: `https://${project.ref}.${this.config.get('GATEWAY_BASE_DOMAIN', { infer: true })}`,
      anonKey: anon,
      // The JWT header is identical for every key, so showing the start reveals nothing.
      serviceRoleKey: revealServiceRole ? serviceRole : `${serviceRole.slice(0, 12)}...********`,
      serviceRoleRevealed: revealServiceRole,
    };
  }

  // --- shared -------------------------------------------------------------------------------

  private confirm(name: string, dto: ConfirmProjectNameDto): void {
    if (dto.confirmName !== name) {
      throw new BadRequestException('confirmName does not match the project name');
    }
  }

  /** A non-deleted project of the organization by id, public ref or slug; must be ACTIVE. */
  private async activeProject(orgId: string, projectRef: string) {
    const project = await this.prisma.project.findFirst({
      where: {
        organizationId: orgId,
        deletedAt: null,
        ...(UUID_PATTERN.test(projectRef)
          ? { id: projectRef.toLowerCase() }
          : PROJECT_REF_PATTERN.test(projectRef)
            ? { ref: projectRef }
            : { slug: projectRef.toLowerCase() }),
      },
      include,
    });
    if (!project) throw new NotFoundException('Project not found');
    if (project.status !== ProjectStatus.ACTIVE || !project.instance) {
      throw new ConflictException('Credentials are available once the project is active');
    }
    return project;
  }

  /** Audit entries carry ids and names only: never passwords, keys or verifiers. */
  private record(
    action: AuditAction,
    org: OrgContext,
    actorId: string,
    project: { id: string; name: string; ref: string },
    ctx: RequestContext,
  ) {
    return this.audit.record({
      action,
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: { projectId: project.id, name: project.name, ref: project.ref },
      ctx,
    });
  }
}
