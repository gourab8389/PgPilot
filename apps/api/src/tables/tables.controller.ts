import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseInterceptors,
  UseFilters,
  BadRequestException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { once } from 'node:events';
import type {
  EditorApplyInput,
  EditorExportInput,
  EditorImportOptions,
  EditorStructureInput,
} from '@pg-pilot/types';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { CurrentOrg, type OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { RATE_LIMITS } from '../throttling/throttling.module';
import { AgentClient } from '../agent/agent-client';
import { TablesService } from './tables.service';
import { TablesExceptionFilter } from './tables-exception.filter';

@OrgScoped()
@Controller('orgs/:orgId/projects/:projectId/tables')
@UseInterceptors(NoStoreInterceptor)
@UseFilters(TablesExceptionFilter)
@Throttle(RATE_LIMITS.query)
export class TablesController {
  constructor(
    private readonly tables: TablesService,
    private readonly agent: AgentClient,
  ) {}
  @Get()
  @RequirePermission('query.read')
  catalog(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
  ) {
    return this.tables.call(org, user.id, project, 'catalog', {});
  }
  @Get('bootstrap')
  @RequirePermission('query.read')
  bootstrap(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
  ) {
    return this.tables.call(org, user.id, project, 'bootstrap', {});
  }
  @Get('schema/details')
  @RequirePermission('query.read')
  graph(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
  ) {
    return this.tables.call(org, user.id, project, 'graph', {});
  }
  @Post('rows/page')
  @HttpCode(200)
  @RequirePermission('query.read')
  page(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Body() input: unknown,
  ) {
    return this.tables.call(org, user.id, project, 'page', input);
  }
  @Post('rows/lookup')
  @HttpCode(200)
  @RequirePermission('query.read')
  lookup(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Body() input: unknown,
  ) {
    return this.tables.call(org, user.id, project, 'lookup', input);
  }
  @Post('rows/apply')
  @HttpCode(200)
  @RequirePermission('query.write')
  apply(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Body() input: EditorApplyInput,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.tables.apply(org, user.id, project, input, ctx);
  }
  @Post('structure/preview')
  @HttpCode(200)
  @RequirePermission('schema.manage')
  preview(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Body() input: EditorStructureInput,
  ) {
    return this.tables.call(org, user.id, project, 'structure/preview', input);
  }
  @Post('structure/apply')
  @HttpCode(200)
  @RequirePermission('schema.manage')
  structure(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Body() input: EditorStructureInput,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.tables.structure(org, user.id, project, input, ctx);
  }
  @Post('import/validate')
  @HttpCode(200)
  @RequirePermission('query.write')
  validateImport(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Req() req: Request,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.upload(org, user.id, project, req, true, ctx);
  }
  @Post('import/run')
  @HttpCode(200)
  @RequirePermission('query.write')
  import(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Req() req: Request,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.upload(org, user.id, project, req, false, ctx);
  }
  private upload(
    org: OrgContext,
    userId: string,
    project: string,
    req: Request,
    dry: boolean,
    ctx: RequestContext,
  ) {
    const metadata = req.headers['x-spernix-table-metadata'];
    if (
      typeof metadata !== 'string' ||
      metadata.length > 8192 ||
      req.headers['content-type'] !== 'application/octet-stream'
    )
      throw new BadRequestException('Send a binary file with bounded import metadata');
    let input: EditorImportOptions;
    try {
      input = JSON.parse(
        Buffer.from(metadata, 'base64url').toString('utf8'),
      ) as EditorImportOptions;
    } catch {
      throw new BadRequestException('Invalid import metadata');
    }
    return this.tables.import(org, userId, project, input, req, dry, ctx);
  }
  @Post('rows/export')
  @HttpCode(200)
  @RequirePermission('query.read')
  async export(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Body() input: EditorExportInput,
    @ReqContext() ctx: RequestContext,
    @Res() res: Response,
  ) {
    this.tables.validate('export', input);
    let count = 0,
      inQuotes = false,
      quotePending = false;
    const decoder = new TextDecoder();
    const disconnected = new AbortController(),
      onClose = () => disconnected.abort();
    res.once('close', onClose);
    const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(80000)]);
    const countRows = (text: string) => {
      for (const character of text) {
        if (input.format === 'csv') {
          if (character === '"') {
            if (inQuotes) {
              if (quotePending) quotePending = false;
              else quotePending = true;
            } else inQuotes = true;
            continue;
          }
          if (quotePending) {
            inQuotes = false;
            quotePending = false;
          }
          if (character === '\n' && !inQuotes) count++;
        } else if (character === '\n') count++;
      }
    };
    try {
      await this.tables.managed(
        org,
        user.id,
        project,
        false,
        async (node, id, session) => {
          const response = await this.agent.tableExport(
            node,
            `/v1/instances/${id}/tables/rows/export`,
            { session, input },
            signal,
          );
          res.setHeader(
            'content-type',
            input.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson',
          );
          res.setHeader(
            'content-disposition',
            `attachment; filename="table-export.${input.format === 'csv' ? 'csv' : 'jsonl'}"`,
          );
          if (!response.body) throw new Error('Missing export stream');
          const reader = response.body.getReader();
          try {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done) break;
              countRows(decoder.decode(chunk.value, { stream: true }));
              if (res.destroyed) throw new Error('Export disconnected');
              if (!res.write(chunk.value)) await once(res, 'drain', { signal });
            }
            countRows(decoder.decode());
          } finally {
            await reader.cancel();
            reader.releaseLock();
          }
        },
        input.queryId,
      );
      await this.tables.exported(
        org,
        user.id,
        project,
        ctx,
        `${input.schema}.${input.table}`,
        Math.max(0, count - (input.format === 'csv' ? 1 : 0)),
      );
      res.end();
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      throw error;
    } finally {
      res.off('close', onClose);
    }
  }
  @Get('schema-history')
  @RequirePermission('query.read')
  history(@CurrentOrg() org: OrgContext, @Param('projectId') project: string) {
    return this.tables.history(org, project);
  }
  @Get('schema/history')
  @RequirePermission('query.read')
  historyAlias(@CurrentOrg() org: OrgContext, @Param('projectId') project: string) {
    return this.tables.history(org, project);
  }
  @Get('schema/migration.sql')
  @RequirePermission('query.read')
  async migration(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Res() res: Response,
  ) {
    await this.tables.project(org.id, project);
    res.setHeader('content-type', 'application/sql; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="migration.sql"');
    const disconnected = new AbortController(),
      onClose = () => disconnected.abort();
    res.once('close', onClose);
    const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(60000)]);
    try {
      for await (const change of this.tables.migration(org, project)) {
        if (signal.aborted) throw new Error('Migration download ended');
        const sql = `-- ${change.createdAt.toISOString()} ${change.success ? 'applied' : 'failed'}\n${
          change.success
            ? change.sqlText
            : change.sqlText
                .split(/\r\n?|\n/)
                .map((line) => `-- ${line}`)
                .join('\n')
        }\n\n`;
        if (!res.write(sql)) await once(res, 'drain', { signal });
      }
      res.end();
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      throw error;
    } finally {
      res.off('close', onClose);
    }
  }
  @Get('views')
  @RequirePermission('query.read')
  views(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
  ) {
    return this.tables.views(org, user.id, project);
  }
  @Post('views')
  @RequirePermission('query.read')
  saveView(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Body() input: unknown,
  ) {
    return this.tables.saveView(org, user.id, project, input);
  }
  @Delete('views/:viewId')
  @HttpCode(204)
  @RequirePermission('query.read')
  deleteView(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') project: string,
    @Param('viewId', new ParseUUIDPipe()) id: string,
  ) {
    return this.tables.deleteView(org, user.id, project, id);
  }
}
@Module({ controllers: [TablesController], providers: [TablesService] })
export class TablesModule {}
