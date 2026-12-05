import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { CurrentOrg, type OrgContext } from '../orgs/rbac/org-context';
import { RequireVerifiedEmail } from '../auth/guards/verified-email.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { TransfersService } from './transfers.service';
import { CreateTransferDto, ConfirmMoveDto } from './dto/transfer.dto';
const uuid = new ParseUUIDPipe();
@ApiTags('data transfer')
@OrgScoped()
@RequireVerifiedEmail()
@Controller('orgs/:orgId/projects/:projectId/transfer')
export class TransfersController {
  constructor(private readonly service: TransfersService) {}
  @Get('tables')
  @RequirePermission('transfer.read')
  @ApiOperation({ summary: 'Catalog tables, estimates, date columns and FK dependencies' })
  tables(@CurrentOrg() org: OrgContext, @Param('projectId') project: string) {
    return this.service.tables(org.id, project);
  }
  @Post('dry-run')
  @HttpCode(200)
  @RequirePermission('transfer.create')
  @ApiOperation({ summary: 'Preview filtered rows, FK closure and target quota' })
  dryRun(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Body() body: CreateTransferDto,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.dryRun(org, project, body, user.id, ctx);
  }
  @Post()
  @HttpCode(202)
  @RequirePermission('transfer.create')
  @ApiOperation({ summary: 'Start COPY or prepare MOVE; MOVE never deletes at this step' })
  create(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Body() body: CreateTransferDto,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.create(org, project, body, user.id, ctx);
  }
  @Get()
  @RequirePermission('transfer.read')
  @ApiOperation({ summary: 'Source project transfer history' })
  list(@CurrentOrg() org: OrgContext, @Param('projectId') project: string) {
    return this.service.list(org.id, project);
  }
  @Get(':id')
  @RequirePermission('transfer.read')
  @ApiOperation({ summary: 'Transfer phases, per-table progress and automatic backup status' })
  get(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('id', uuid) id: string,
  ) {
    return this.service.get(org.id, project, id);
  }
  @Post(':id/cancel')
  @HttpCode(202)
  @RequirePermission('transfer.create')
  @ApiOperation({
    summary: 'Request cancellation; committed copy batches stay and active deletion rolls back',
  })
  cancel(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.cancel(org, project, id, user.id, ctx);
  }
  @Post(':id/confirm-move')
  @HttpCode(202)
  @RequirePermission('transfer.move')
  @ApiOperation({
    summary:
      'Second typed confirmation after verification and completed PRE_TRANSFER source backup',
  })
  confirm(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('id', uuid) id: string,
    @Body() body: ConfirmMoveDto,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.confirm(org, project, id, body, user.id, ctx);
  }
  @Get(':id/report')
  @RequirePermission('transfer.read')
  @ApiOperation({
    summary: 'Download JSON or CSV counts, aggregate checksums and timings without row data',
  })
  async report(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('id', uuid) id: string,
    @Query('format') format: string | undefined,
    @Res() response: Response,
  ) {
    if (format && !['json', 'csv'].includes(format))
      throw new BadRequestException('Choose JSON or CSV report format');
    const report = await this.service.report(org.id, project, id);
    if (format === 'csv') {
      const columns = [
        'startedAt',
        'finishedAt',
        'preparingMs',
        'copyingMs',
        'verifyingMs',
        'deletingMs',
        'schema',
        'table',
        'rowsPlanned',
        'rowsCopied',
        'rowsVerified',
        'rowsDeleted',
        'bytes',
        'sourceKeyChecksum',
        'targetKeyChecksum',
        'sourceChecksum',
        'targetChecksum',
      ];
      const cell = (value: unknown) => {
        const v = String(value ?? '');
        return '"' + (/^[=+@-]/.test(v) ? "'" + v : v).replaceAll('"', '""') + '"';
      };
      const rows = report.tables.map((t) =>
        columns
          .map((col) =>
            cell(
              (
                {
                  ...t,
                  startedAt: report.startedAt?.toISOString(),
                  finishedAt: report.finishedAt?.toISOString(),
                  ...report.timings,
                } as unknown as Record<string, unknown>
              )[col],
            ),
          )
          .join(','),
      );
      response
        .type('text/csv')
        .attachment(`transfer-${id}.csv`)
        .send([columns.join(','), ...rows].join('\r\n'));
    } else
      response
        .type('application/json')
        .attachment(`transfer-${id}.json`)
        .send(JSON.stringify(report));
  }
}
