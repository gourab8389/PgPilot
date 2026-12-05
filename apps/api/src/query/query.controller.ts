import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { QueryRunResponse, SchemaCatalog, TableDataResult, TableInfo } from '@pg-pilot/types';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { CursorPage } from '../orgs/dto/common.dto';
import { CurrentOrg } from '../orgs/rbac/org-context';
import type { OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { RATE_LIMITS } from '../throttling/throttling.module';
import {
  CreateSavedQueryDto,
  QueryHistoryQueryDto,
  RunQueryDto,
  SavedQueryDto,
  SchemaQueryDto,
  TableDataQueryDto,
  UpdateSavedQueryDto,
} from './dto/query.dto';
import { QueryService, type QueryHistoryItem } from './query.service';
import { SavedQueriesService } from './saved-queries.service';

const PROJECT_PARAM = ApiParam({
  name: 'projectId',
  description: 'Project ref (20 characters), id (UUID) or slug',
});
const NOT_ACTIVE = ApiConflictResponse({ description: 'The project is not ACTIVE' });

/** SQL editor: queries, schema browsing, history and saved queries. Responses are uncacheable. */
@ApiTags('query')
@OrgScoped()
@Controller('orgs/:orgId/projects/:projectId')
@UseInterceptors(NoStoreInterceptor)
export class QueryController {
  constructor(
    private readonly queries: QueryService,
    private readonly saved: SavedQueriesService,
  ) {}

  @Post('query')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.query)
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({
    summary: 'Run SQL',
    description:
      '`read` runs in a READ ONLY transaction enforced by Postgres; `write` needs query.write. ' +
      'Limits are clamped (timeout max 60 s, rows max 10000, response 5 MB). 60 per minute per user.',
  })
  run(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: RunQueryDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<QueryRunResponse> {
    return this.queries.execute(org, user.id, projectId, dto, ctx);
  }

  @Post('query/:queryId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({ summary: 'Cancel a running query started by the caller' })
  cancel(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('queryId') queryId: string,
  ): Promise<{ cancelled: boolean }> {
    return this.queries.cancel(org, user.id, projectId, queryId);
  }

  @Get('schema')
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({ summary: 'Schemas, tables, views, functions, enums and extensions' })
  schema(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Query() query: SchemaQueryDto,
  ): Promise<SchemaCatalog> {
    return this.queries.schema(org, projectId, query.showSystem === true);
  }

  @Get('schema/tables/:schema/:table')
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({ summary: 'Columns, keys and indexes of one table' })
  table(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('schema') schema: string,
    @Param('table') table: string,
  ): Promise<TableInfo> {
    return this.queries.table(org, projectId, schema, table);
  }

  @Get('schema/tables/:schema/:table/data')
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({ summary: 'A page of rows from a table or view (read only)' })
  tableData(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('schema') schema: string,
    @Param('table') table: string,
    @Query() query: TableDataQueryDto,
  ): Promise<TableDataResult> {
    return this.queries.tableData(org, projectId, schema, table, query);
  }

  // --- history ---------------------------------------------------------------------------------

  @Get('query-history')
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: "The caller's own query history, newest first" })
  history(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Query() query: QueryHistoryQueryDto,
  ): Promise<CursorPage<QueryHistoryItem>> {
    return this.queries.history(org, user.id, projectId, query.cursor, query.limit);
  }

  @Delete('query-history')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Delete the caller’s whole query history of this project' })
  clearHistory(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<void> {
    return this.queries.clearHistory(org, user.id, projectId);
  }

  @Delete('query-history/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Delete one of the caller’s own history entries' })
  deleteHistory(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.queries.deleteHistory(org, user.id, projectId, id);
  }

  // --- saved queries -------------------------------------------------------------------------------

  @Get('saved-queries')
  @RequirePermission('query.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Own and shared saved queries' })
  @ApiOkResponse({ type: [SavedQueryDto] })
  listSaved(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<SavedQueryDto[]> {
    return this.saved.list(org, user.id, projectId);
  }

  @Post('saved-queries')
  @RequirePermission('query.write')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Save a query' })
  createSaved(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: CreateSavedQueryDto,
  ): Promise<SavedQueryDto> {
    return this.saved.create(org, user.id, projectId, dto);
  }

  @Patch('saved-queries/:id')
  @RequirePermission('query.write')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Rename, edit or share a saved query (creator only)' })
  updateSaved(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSavedQueryDto,
  ): Promise<SavedQueryDto> {
    return this.saved.update(org, user.id, projectId, id, dto);
  }

  @Delete('saved-queries/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('query.write')
  @PROJECT_PARAM
  @ApiOperation({
    summary: 'Delete a saved query (creator; OWNER and ADMIN may delete shared ones)',
  })
  removeSaved(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.saved.remove(org, user.id, projectId, id);
  }
}
