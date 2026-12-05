import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuditLogsService } from './audit-logs.service';
import { AuditLogDto, AuditLogPageDto, AuditLogQueryDto } from './dto/audit-log.dto';
import { CursorPage } from './dto/common.dto';
import { CurrentOrg } from './rbac/org-context';
import type { OrgContext } from './rbac/org-context';
import { OrgScoped, RequirePermission } from './rbac/permissions.guard';

@ApiTags('audit')
@OrgScoped()
@Controller('orgs/:orgId/audit-logs')
export class AuditLogsController {
  constructor(private readonly auditLogs: AuditLogsService) {}

  @Get()
  @RequirePermission('audit.read')
  @ApiOperation({ summary: 'Organization audit log, newest first (cursor pagination)' })
  @ApiOkResponse({ type: AuditLogPageDto })
  list(
    @CurrentOrg() org: OrgContext,
    @Query() query: AuditLogQueryDto,
  ): Promise<CursorPage<AuditLogDto>> {
    return this.auditLogs.list(org.id, query);
  }
}
