import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { RequireVerifiedEmail } from '../auth/guards/verified-email.guard';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { CurrentOrg } from '../orgs/rbac/org-context';
import type { OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { BackupsService } from './backups.service';
import { DeletedProjectDto, RestoreBackupDto, RestoreJobDto } from './dto/backups.dto';

/** Deleted projects whose final backup is still retained, and restoring them. */
@ApiTags('backups')
@OrgScoped()
@Controller('orgs/:orgId/deleted-projects')
@UseInterceptors(NoStoreInterceptor)
export class DeletedProjectsController {
  constructor(private readonly backups: BackupsService) {}

  @Get()
  @RequirePermission('backup.restore')
  @ApiOperation({ summary: 'Deleted projects with a retained final backup (7 days)' })
  list(@CurrentOrg() org: OrgContext): Promise<DeletedProjectDto[]> {
    return this.backups.listDeleted(org.id);
  }

  @Post(':deletedProjectId/restore')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireVerifiedEmail()
  @RequirePermission('backup.restore')
  @ApiOperation({ summary: 'Restore the final backup of a deleted project into a NEW project' })
  restore(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('deletedProjectId', ParseUUIDPipe) deletedProjectId: string,
    @Body() dto: RestoreBackupDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<RestoreJobDto> {
    return this.backups.restoreDeleted(org, user.id, deletedProjectId, dto, ctx);
  }

  @Get(':deletedProjectId/restores/:restoreId')
  @RequirePermission('backup.restore')
  @ApiOperation({ summary: 'Progress of a restore started from a deleted project' })
  restoreJob(
    @CurrentOrg() org: OrgContext,
    @Param('deletedProjectId', ParseUUIDPipe) deletedProjectId: string,
    @Param('restoreId', ParseUUIDPipe) restoreId: string,
  ): Promise<RestoreJobDto> {
    return this.backups.deletedRestoreJob(org, deletedProjectId, restoreId);
  }
}
