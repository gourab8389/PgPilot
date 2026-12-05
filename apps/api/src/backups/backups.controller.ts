import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common';
import { ApiConflictResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { RequireVerifiedEmail } from '../auth/guards/verified-email.guard';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { CurrentOrg } from '../orgs/rbac/org-context';
import type { OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { RATE_LIMITS } from '../throttling/throttling.module';
import { BackupsService } from './backups.service';
import {
  BackupDto,
  BackupScheduleDto,
  CreateBackupDto,
  CreateExportDto,
  DownloadLinkDto,
  ExportDto,
  RestoreBackupDto,
  RestoreJobDto,
  UpdateBackupScheduleDto,
} from './dto/backups.dto';

const PROJECT_PARAM = ApiParam({
  name: 'projectId',
  description: 'Project ref (20 characters), id (UUID) or slug',
});
const NOT_ACTIVE = ApiConflictResponse({ description: 'The project is not ACTIVE' });

/** Backups, restore, data exports and the backup schedule. Responses are uncacheable. */
@ApiTags('backups')
@OrgScoped()
@Controller('orgs/:orgId/projects/:projectId')
@UseInterceptors(NoStoreInterceptor)
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  @Post('backups')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('backup.create')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({
    summary: 'Start a backup',
    description: 'Runs in the background. At most 20 stored backups per project (409 beyond).',
  })
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: CreateBackupDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<BackupDto> {
    return this.backups.create(org, user.id, projectId, dto, ctx);
  }

  @Get('backups')
  @RequirePermission('backup.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Backups of the project, newest first' })
  list(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string): Promise<BackupDto[]> {
    return this.backups.list(org, projectId);
  }

  @Get('backups/:id')
  @RequirePermission('backup.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'One backup: status, size, trigger, dates' })
  get(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BackupDto> {
    return this.backups.get(org, projectId, id);
  }

  @Post('backups/:id/download-link')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.reveal)
  @RequirePermission('backup.download')
  @PROJECT_PARAM
  @ApiOperation({
    summary: 'A link that downloads the decrypted backup',
    description: 'Valid for 5 minutes, audited, 10 per minute per user.',
  })
  downloadLink(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<DownloadLinkDto> {
    return this.backups.downloadLink(org, user.id, projectId, id, ctx);
  }

  @Delete('backups/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('backup.delete')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Delete a backup (the stored file first, then the record)' })
  remove(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.backups.remove(org, user.id, projectId, id, ctx);
  }

  @Post('backups/:id/restore')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireVerifiedEmail()
  @RequirePermission('backup.restore')
  @PROJECT_PARAM
  @ApiOperation({
    summary: 'Restore a backup into a NEW project',
    description:
      'Creates a new project (respecting the project limit) and fills it. The original is never changed.',
  })
  restore(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RestoreBackupDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<RestoreJobDto> {
    return this.backups.restore(org, user.id, projectId, id, dto, ctx);
  }

  @Get('restores/:restoreId')
  @RequirePermission('backup.restore')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Progress of a restore' })
  restoreJob(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('restoreId', ParseUUIDPipe) restoreId: string,
  ): Promise<RestoreJobDto> {
    return this.backups.restoreJob(org, projectId, restoreId);
  }

  // --- exports -------------------------------------------------------------------------------

  @Post('exports')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('export.create')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({
    summary: 'Export table data as a zip of CSV or JSON Lines',
    description: 'For analysis and moving data, not a backup. Expires after 24 hours.',
  })
  createExport(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: CreateExportDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<ExportDto> {
    return this.backups.createExport(org, user.id, projectId, dto, ctx);
  }

  @Get('exports')
  @RequirePermission('export.download')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Exports of the project, newest first' })
  listExports(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
  ): Promise<ExportDto[]> {
    return this.backups.listExports(org, projectId);
  }

  @Post('exports/:id/download-link')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.reveal)
  @RequirePermission('export.download')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'A link that downloads the export (5 minutes, audited)' })
  exportDownloadLink(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<DownloadLinkDto> {
    return this.backups.exportDownloadLink(org, user.id, projectId, id, ctx);
  }

  // --- schedule ------------------------------------------------------------------------------

  @Get('backup-schedule')
  @RequirePermission('backup.schedule')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'The automatic backup schedule' })
  getSchedule(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
  ): Promise<BackupScheduleDto> {
    return this.backups.getSchedule(org, projectId);
  }

  @Put('backup-schedule')
  @RequirePermission('backup.schedule')
  @PROJECT_PARAM
  @ApiOperation({
    summary: 'Enable, change or disable the schedule',
    description:
      'DAILY, or WEEKLY on Sundays, at hourUtc. Backups older than retentionDays are deleted.',
  })
  putSchedule(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: UpdateBackupScheduleDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<BackupScheduleDto> {
    return this.backups.putSchedule(org, user.id, projectId, dto, ctx);
  }
}
