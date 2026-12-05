import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Put,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { MAX_PROJECTS_PER_ORG } from '@pg-pilot/types';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { RequireVerifiedEmail } from '../auth/guards/verified-email.guard';
import { CurrentOrg } from '../orgs/rbac/org-context';
import type { OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import {
  CreateProjectDto,
  DeleteProjectDto,
  ProjectDto,
  ProjectListQueryDto,
  ProjectPageDto,
  UpdateProjectDto,
} from './dto/project.dto';
import { QuotaService } from './quota.service';
import { IsInt, Min, IsString, IsIn, IsOptional, Length } from 'class-validator';
import { ProjectsService } from './projects.service';

class FreeSpaceDto {
  @IsString() @Length(1, 63) schema!: string;
  @IsString() @Length(1, 63) table!: string;
  @IsIn(['vacuum', 'truncate', 'drop']) action!: 'vacuum' | 'truncate' | 'drop';
  @IsOptional() @IsString() @Length(1, 63) confirmName?: string;
}

class UpdateQuotaDto {
  @IsInt() @Min(0) extraQuotaGb!: number;
}

const PROJECT_PARAM = ApiParam({ name: 'projectId', description: 'Project id (UUID) or slug' });

@ApiTags('projects')
@OrgScoped()
@Controller('orgs/:orgId/projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly quotas: QuotaService,
  ) {}

  @Get(':projectId/usage')
  @RequirePermission('project.read')
  @ApiOperation({ summary: 'Database and file storage usage, base and extra quota' })
  usage(@CurrentOrg() org: OrgContext, @Param('projectId') id: string) {
    return this.quotas.usage(org.id, id);
  }
  @Post(':projectId/storage/free-space')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('schema.manage')
  @RequireVerifiedEmail()
  @ApiOperation({
    summary: 'Run bounded VACUUM or typed-confirmed TRUNCATE/DROP on a selected table',
  })
  freeSpace(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') id: string,
    @Body() body: FreeSpaceDto,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.quotas.freeSpace(org.id, id, body, user.id, ctx);
  }
  @Put(':projectId/quota')
  @RequirePermission('project.quota.manage')
  @RequireVerifiedEmail()
  @ApiOperation({ summary: 'Update extra GiB for database and file storage independently' })
  quota(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') id: string,
    @Body() body: UpdateQuotaDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.quotas.update(org.id, id, body.extraQuotaGb, user.id, ctx);
  }

  @Post()
  @RequirePermission('project.create')
  @RequireVerifiedEmail()
  @ApiOperation({
    summary: 'Create a project (starts PENDING; provisioning runs in the background)',
    description: `Requires a verified email address. At most ${MAX_PROJECTS_PER_ORG} projects per organization.`,
  })
  @ApiCreatedResponse({ type: ProjectDto })
  @ApiConflictResponse({ description: 'Project limit reached' })
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateProjectDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<ProjectDto> {
    return this.projects.create(org, user.id, dto, ctx);
  }

  @Get()
  @RequirePermission('project.read')
  @ApiOperation({ summary: 'List projects (cursor pagination, status filter, name search)' })
  @ApiOkResponse({ type: ProjectPageDto })
  list(
    @CurrentOrg() org: OrgContext,
    @Query() query: ProjectListQueryDto,
  ): Promise<ProjectPageDto> {
    return this.projects.list(org.id, query);
  }

  @Get(':projectId')
  @RequirePermission('project.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Project details' })
  @ApiOkResponse({ type: ProjectDto })
  get(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string): Promise<ProjectDto> {
    return this.projects.get(org.id, projectId);
  }

  @Patch(':projectId')
  @RequirePermission('project.update')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Rename a project' })
  @ApiOkResponse({ type: ProjectDto })
  rename(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: UpdateProjectDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<ProjectDto> {
    return this.projects.rename(org, user.id, projectId, dto, ctx);
  }

  @Delete(':projectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('project.delete')
  @PROJECT_PARAM
  @ApiOperation({
    summary: 'Delete a project (requires the exact name)',
    description: 'Moves it to DELETING; it becomes DELETED once its database is removed.',
  })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'confirmName mismatch' })
  remove(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: DeleteProjectDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.projects.remove(org, user.id, projectId, dto, ctx);
  }

  @Post(':projectId/pause')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('project.update')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Pause an ACTIVE project (stops its database in the background)' })
  @ApiAcceptedResponse({ type: ProjectDto })
  @ApiConflictResponse({ description: 'The project is not ACTIVE' })
  pause(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<ProjectDto> {
    return this.projects.pause(org, user.id, projectId, ctx);
  }

  @Post(':projectId/resume')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('project.update')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Resume a PAUSED project (starts its database in the background)' })
  @ApiAcceptedResponse({ type: ProjectDto })
  @ApiConflictResponse({ description: 'The project is not PAUSED' })
  resume(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<ProjectDto> {
    return this.projects.resume(org, user.id, projectId, ctx);
  }

  @Post(':projectId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('project.update')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Retry provisioning a FAILED project' })
  @ApiAcceptedResponse({ type: ProjectDto })
  @ApiConflictResponse({ description: 'The project is not FAILED' })
  retry(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<ProjectDto> {
    return this.projects.retry(org, user.id, projectId, ctx);
  }
}
