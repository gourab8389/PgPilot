import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Param,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import {
  defaultStoragePolicies,
  STORAGE_OPERATIONS,
  STORAGE_POLICY_RULES,
  storageVerdict,
  validStoragePath,
  type StorageOperation,
  type StoragePolicies,
  type StoragePolicyRule,
} from '@pg-pilot/types';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentOrg, type OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { AgentRequestError } from '../agent/agent-client';
import { AgentErrorsInterceptor } from './agent-errors.interceptor';
import { StorageProjects } from './storage-projects';
import { StorageAgent } from './storage-agent';
import { BucketsService } from './buckets.service';

export class PoliciesDto {
  @IsIn(STORAGE_POLICY_RULES) READ!: StoragePolicyRule;
  @IsIn(STORAGE_POLICY_RULES) WRITE!: StoragePolicyRule;
  @IsIn(STORAGE_POLICY_RULES) DELETE!: StoragePolicyRule;
  @IsIn(STORAGE_POLICY_RULES) LIST!: StoragePolicyRule;
}
export class TestPolicyDto {
  @IsIn(['anon', 'authenticated', 'service_role']) role!: 'anon' | 'authenticated' | 'service_role';
  @IsOptional() @IsString() @Length(1, 256) sub?: string;
  @IsIn(STORAGE_OPERATIONS) operation!: StorageOperation;
  @IsString() @Length(1, 1024) path!: string;
}
@Injectable()
export class PoliciesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: StorageProjects,
    private readonly buckets: BucketsService,
    private readonly agent: StorageAgent,
    private readonly audit: AuditService,
  ) {}
  private async resolve(org: string, projectRef: string, bucketRef: string) {
    const project = await this.projects.find(org, projectRef);
    return { project, bucket: await this.buckets.find(project.id, bucketRef) };
  }
  async get(org: string, projectRef: string, bucketRef: string): Promise<StoragePolicies> {
    const { bucket } = await this.resolve(org, projectRef, bucketRef);
    const rows = await this.prisma.bucketPolicy.findMany({ where: { bucketId: bucket.id } });
    return Object.assign(
      defaultStoragePolicies(),
      Object.fromEntries(rows.map((row) => [row.operation, row.rule])),
    );
  }
  async put(
    org: OrgContext,
    user: string,
    projectRef: string,
    bucketRef: string,
    rules: PoliciesDto,
    ctx: RequestContext,
  ) {
    const { bucket, project } = await this.resolve(org.id, projectRef, bucketRef);
    await this.prisma.$transaction(
      STORAGE_OPERATIONS.map((operation) =>
        this.prisma.bucketPolicy.upsert({
          where: { bucketId_operation: { bucketId: bucket.id, operation } },
          create: { bucketId: bucket.id, operation, rule: rules[operation] },
          update: { rule: rules[operation] },
        }),
      ),
    );
    await this.audit.record({
      action: 'bucket.policy_updated',
      actorUserId: user,
      organizationId: org.id,
      targetType: 'bucket',
      targetId: bucket.id,
      metadata: { projectId: project.id, ...rules },
      ctx,
    });
    return this.get(org.id, projectRef, bucketRef);
  }
  async test(org: string, projectRef: string, bucketRef: string, dto: TestPolicyDto) {
    if (!validStoragePath(dto.path)) throw new BadRequestException('Invalid object path');
    if (dto.role === 'authenticated' && !dto.sub)
      throw new BadRequestException('Authenticated identity requires a sample sub');
    const { project, bucket } = await this.resolve(org, projectRef, bucketRef);
    const policies = await this.get(org, projectRef, bucketRef);
    // LIST OWNER_ONLY filters a listing to this sub; a single path is not a listing owner.
    if (dto.operation === 'LIST')
      return storageVerdict({
        identity: dto,
        operation: dto.operation,
        rule: policies.LIST,
        public: bucket.public,
        owner: dto.sub,
      });
    let head: { owner?: string | null } | null = null;
    try {
      head = await this.agent.head(
        this.projects.context(project).agentUrl,
        bucket.backendName,
        dto.path,
      );
    } catch (error) {
      if (!(error instanceof AgentRequestError && error.status === 404)) throw error;
    }
    return storageVerdict({
      identity: dto,
      operation: dto.operation,
      rule: policies[dto.operation],
      public: bucket.public,
      owner: head?.owner,
      creating: dto.operation === 'WRITE' && !head,
    });
  }
}
@OrgScoped()
@Controller('orgs/:orgId/projects/:projectId/storage/buckets/:bucketId/policies')
@UseInterceptors(NoStoreInterceptor, AgentErrorsInterceptor)
export class PoliciesController {
  constructor(private readonly service: PoliciesService) {}
  @Get()
  @RequirePermission('storage.policy.manage')
  get(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('bucketId') bucket: string,
  ) {
    return this.service.get(org.id, project, bucket);
  }
  @Put()
  @RequirePermission('storage.policy.manage')
  put(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Param('bucketId') bucket: string,
    @Body() dto: PoliciesDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.put(org, user.id, project, bucket, dto, ctx);
  }
  @Post('test')
  @RequirePermission('storage.policy.manage')
  test(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('bucketId') bucket: string,
    @Body() dto: TestPolicyDto,
  ) {
    return this.service.test(org.id, project, bucket, dto);
  }
}
