import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BACKUP_LIMITS, MAX_PROJECTS_PER_ORG, PROJECT_TIER_RESOURCES } from '@pg-pilot/types';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import { nextAvailableSlug, slugify } from '../auth/slug.util';
import { Prisma, ProjectStatus } from '../generated/prisma/client';
import { toCursorPage } from '../orgs/dto/common.dto';
import { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { isUniqueViolation, serializable } from '../prisma/transactions';
import { assertTransition, ProjectStateService } from '../provisioning/project-state.service';
import { JobActor } from '../provisioning/provisioning.constants';
import { ProvisioningQueue } from '../provisioning/provisioning.queue';
import { generateProjectRef, PROJECT_REF_PATTERN } from './project-ref';
import {
  CreateProjectDto,
  DeleteProjectDto,
  ProjectDto,
  ProjectListQueryDto,
  ProjectPageDto,
  UpdateProjectDto,
} from './dto/project.dto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJECT_NOT_FOUND_MESSAGE = 'Project not found';
/** Retries when a concurrent request claims the same generated slug. */
const MAX_CREATE_ATTEMPTS = 3;

const withCreator = {
  createdBy: { select: { id: true, name: true } },
  // Limits only: connection details and the password are never part of a project response.
  instance: { select: { kind: true, cpuLimit: true, memoryLimitMb: true, maxConnections: true } },
} as const;
type ProjectWithCreator = Prisma.ProjectGetPayload<{ include: typeof withCreator }>;

function toProject(project: ProjectWithCreator): ProjectDto {
  return {
    id: project.id,
    extraQuotaGb: project.extraQuotaGb,
    quotaReadOnly: project.quotaReadOnly,
    organizationId: project.organizationId,
    name: project.name,
    slug: project.slug,
    ref: project.ref,
    region: project.region,
    environment: project.environment,
    postgresVersion: project.postgresVersion,
    tier: project.tier,
    status: project.status,
    statusMessage: project.statusMessage,
    resources: project.instance
      ? {
          kind: project.instance.kind,
          cpuLimit: Number(project.instance.cpuLimit),
          memoryLimitMb: project.instance.memoryLimitMb,
          maxConnections: project.instance.maxConnections,
        }
      : PROJECT_TIER_RESOURCES[project.tier],
    createdBy: project.createdBy,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

/**
 * Projects. Requests only record intent and enqueue work: the provisioning worker creates,
 * pauses, resumes and removes the database through the agent and moves the status on.
 */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly state: ProjectStateService,
    private readonly queue: ProvisioningQueue,
  ) {}

  async create(
    org: OrgContext,
    actorId: string,
    dto: CreateProjectDto,
    ctx: RequestContext,
    beforeEnqueue?: (projectId: string) => Promise<void>,
  ): Promise<ProjectDto> {
    const project = await this.insertWithUniqueSlug(org.id, actorId, dto);

    await this.audit.record({
      action: 'project.created',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: {
        projectId: project.id,
        name: project.name,
        slug: project.slug,
        environment: project.environment,
        tier: project.tier,
      },
      ctx,
    });
    // After the insert has committed, so the worker always finds the project.
    await beforeEnqueue?.(project.id);
    await this.queue.enqueueSafely('provision', project.id);
    return toProject(project);
  }

  /** Creates the project a restore fills; same limits and provisioning as any new project. */
  createForRestore(
    org: OrgContext,
    actorId: string,
    input: {
      name: string;
      environment: CreateProjectDto['environment'];
      tier: CreateProjectDto['tier'];
      postgresVersion: CreateProjectDto['postgresVersion'];
    },
    ctx: RequestContext,
    beforeEnqueue: (projectId: string) => Promise<void>,
  ): Promise<ProjectDto> {
    return this.create(
      org,
      actorId,
      Object.assign(new CreateProjectDto(), input),
      ctx,
      beforeEnqueue,
    );
  }

  /** Non-deleted projects, newest first, filtered by status and name. */
  async list(orgId: string, query: ProjectListQueryDto): Promise<ProjectPageDto> {
    const where: Prisma.ProjectWhereInput = {
      organizationId: orgId,
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.project.findMany({
        where,
        include: withCreator,
        orderBy: { id: 'desc' },
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      }),
      this.prisma.project.count({ where }),
    ]);
    return { ...toCursorPage(rows, query.limit, (p) => p.id, toProject), total };
  }

  async get(orgId: string, projectRef: string): Promise<ProjectDto> {
    return toProject(await this.find(orgId, projectRef));
  }

  async rename(
    org: OrgContext,
    actorId: string,
    projectRef: string,
    dto: UpdateProjectDto,
    ctx: RequestContext,
  ): Promise<ProjectDto> {
    const existing = await this.find(org.id, projectRef);
    const project = await this.prisma.project.update({
      where: { id: existing.id },
      data: { name: dto.name },
      include: withCreator,
    });

    await this.audit.record({
      action: 'project.updated',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: { projectId: project.id, oldName: existing.name, newName: project.name },
      ctx,
    });
    return toProject(project);
  }

  /**
   * Moves the project to DELETING and enqueues removal of its database. It becomes DELETED
   * (and its slug free) only once the agent confirms everything is gone.
   */
  async remove(
    org: OrgContext,
    actorId: string,
    projectRef: string,
    dto: DeleteProjectDto,
    ctx: RequestContext,
  ): Promise<void> {
    const project = await this.find(org.id, projectRef);
    if (dto.confirmName !== project.name) {
      throw new BadRequestException('confirmName does not match the project name');
    }

    // A final backup is queued before the project changes state, so a refusal changes nothing.
    let finalBackupId: string | undefined;
    if (dto.keepFinalBackup) {
      if (project.status !== ProjectStatus.ACTIVE) {
        throw new ConflictException('Resume the project first to keep a final backup');
      }
      const backup = await this.prisma.backup.create({
        data: {
          projectId: project.id,
          createdById: actorId,
          type: 'FULL',
          format: 'CUSTOM',
          trigger: 'PRE_DELETE',
          postgresVersion: project.postgresVersion,
          expiresAt: new Date(Date.now() + BACKUP_LIMITS.finalBackupDays * 86_400_000),
        },
      });
      finalBackupId = backup.id;
    }

    await this.state.transitionOrThrow(project, ProjectStatus.DELETING, 'delete', {
      statusMessage: finalBackupId ? 'Taking a final backup, then deleting' : 'Deleting project',
    });

    await this.audit.record({
      action: 'project.deleted',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: {
        projectId: project.id,
        name: project.name,
        slug: project.slug,
        keepFinalBackup: !!finalBackupId,
      },
      ctx,
    });
    await this.queue.enqueueSafely('deprovision', project.id, undefined, finalBackupId);
  }

  /** Enqueues stopping the database; the worker moves ACTIVE to PAUSED once it is stopped. */
  async pause(
    org: OrgContext,
    actorId: string,
    projectRef: string,
    ctx: RequestContext,
  ): Promise<ProjectDto> {
    const project = await this.find(org.id, projectRef);
    assertTransition(project.status, ProjectStatus.PAUSED, 'pause');
    await this.queue.enqueue('pause', project.id, jobActor(actorId, ctx));
    return toProject(project);
  }

  /** Enqueues starting the database; the worker moves PAUSED to ACTIVE once it answers. */
  async resume(
    org: OrgContext,
    actorId: string,
    projectRef: string,
    ctx: RequestContext,
  ): Promise<ProjectDto> {
    const project = await this.find(org.id, projectRef);
    assertTransition(project.status, ProjectStatus.ACTIVE, 'resume');
    await this.queue.enqueue('resume', project.id, jobActor(actorId, ctx));
    return toProject(project);
  }

  /** FAILED -> PENDING, and provisioning starts again from scratch. */
  async retry(
    org: OrgContext,
    actorId: string,
    projectRef: string,
    ctx: RequestContext,
  ): Promise<ProjectDto> {
    const project = await this.find(org.id, projectRef);
    await this.state.transitionOrThrow(project, ProjectStatus.PENDING, 'retry', {
      statusMessage: null,
    });
    await this.audit.record({
      action: 'project.retried',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: { projectId: project.id, name: project.name },
      ctx,
    });
    await this.queue.enqueueSafely('provision', project.id);
    return this.get(org.id, project.id);
  }

  /**
   * Inserts the project with the first free slug derived from its name ("api", "api-2", ...).
   * SERIALIZABLE so concurrent creates cannot exceed the per-organization limit; a slug taken by a
   * concurrent request (unique violation) is retried with the next suffix.
   */
  private async insertWithUniqueSlug(
    orgId: string,
    actorId: string,
    dto: CreateProjectDto,
  ): Promise<ProjectWithCreator> {
    const baseSlug = slugify(dto.name);
    for (let attempt = 1; ; attempt++) {
      try {
        return await serializable(this.prisma, async (tx) => {
          const active = await tx.project.count({
            where: { organizationId: orgId, deletedAt: null },
          });
          if (active >= MAX_PROJECTS_PER_ORG) {
            throw new ConflictException(
              `An organization can have at most ${MAX_PROJECTS_PER_ORG} projects`,
            );
          }
          const taken = await tx.project.findMany({
            where: { organizationId: orgId, deletedAt: null, slug: { startsWith: baseSlug } },
            select: { slug: true },
          });
          return tx.project.create({
            data: {
              organizationId: orgId,
              name: dto.name,
              slug: nextAvailableSlug(
                baseSlug,
                taken.map((p) => p.slug),
              ),
              environment: dto.environment,
              tier: dto.tier,
              postgresVersion: dto.postgresVersion,
              createdById: actorId,
              ref: generateProjectRef(),
            },
            include: withCreator,
          });
        });
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= MAX_CREATE_ATTEMPTS) throw error;
      }
    }
  }

  /** A non-deleted project of the organization, by id or slug; 404 otherwise (incl. other orgs). */
  private async find(orgId: string, projectRef: string): Promise<ProjectWithCreator> {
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
      include: withCreator,
    });
    if (!project) throw new NotFoundException(PROJECT_NOT_FOUND_MESSAGE);
    return project;
  }
}

function jobActor(userId: string, ctx: RequestContext): JobActor {
  return { userId, ip: ctx.ip, userAgent: ctx.userAgent };
}
