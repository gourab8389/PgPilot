import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { CurrentOrg } from '../orgs/rbac/org-context';
import type { OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { AgentErrorsInterceptor } from '../storage/agent-errors.interceptor';
import { DataApiService } from './dataapi.service';
import {
  DataApiDto,
  EnableRlsDto,
  RealtimeDto,
  RealtimeUsageDto,
  SetGrantsDto,
  SetRealtimeTablesDto,
  TableGrantsDto,
  UpdateDataApiDto,
} from './dto/dataapi.dto';

const PROJECT_PARAM = ApiParam({
  name: 'projectId',
  description: 'Project ref (20 characters), id (UUID) or slug',
});

/** Data API settings, table access and Realtime. Responses are uncacheable and carry no secrets. */
@ApiTags('data-api')
@OrgScoped()
@Controller('orgs/:orgId/projects/:projectId')
@UseInterceptors(NoStoreInterceptor, AgentErrorsInterceptor)
export class DataApiController {
  constructor(private readonly service: DataApiService) {}

  @Get('data-api')
  @RequirePermission('dataapi.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Data API settings, status and project URL' })
  get(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string): Promise<DataApiDto> {
    return this.service.get(org.id, projectId);
  }

  @Put('data-api/enable')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('dataapi.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Turn the Data API on (starts PostgREST for this project)' })
  enable(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<DataApiDto> {
    return this.service.enable(org, user.id, projectId, ctx);
  }

  @Put('data-api/disable')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('dataapi.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Turn the Data API off (grants are kept)' })
  disable(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<DataApiDto> {
    return this.service.disable(org, user.id, projectId, ctx);
  }

  @Patch('data-api')
  @RequirePermission('dataapi.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Exposed schemas, max rows and CORS origins' })
  update(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: UpdateDataApiDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<DataApiDto> {
    return this.service.update(org, user.id, projectId, dto, ctx);
  }

  @Get('data-api/tables')
  @RequirePermission('dataapi.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Tables of the exposed schemas with RLS status and anon/authenticated grants' })
  tables(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string): Promise<TableGrantsDto[]> {
    return this.service.tables(org.id, projectId);
  }

  @Put('data-api/tables/:schema/:table/rls')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('dataapi.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Turn row level security on for a table (needs confirmed: true)' })
  enableRls(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('schema') schema: string,
    @Param('table') table: string,
    @Body() _dto: EnableRlsDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.service.enableRls(org, user.id, projectId, schema, table, ctx);
  }

  @Put('data-api/tables/:schema/:table/grants')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('dataapi.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Set exactly which operations a public role may run on a table' })
  setGrants(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('schema') schema: string,
    @Param('table') table: string,
    @Body() dto: SetGrantsDto,
  ): Promise<void> {
    return this.service.setGrants(org.id, projectId, schema, table, dto);
  }

  @Post('data-api/reload')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('dataapi.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Reload the schema cache after changing tables' })
  reload(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string): Promise<void> {
    return this.service.reload(org.id, projectId);
  }

  // --- realtime ------------------------------------------------------------------------------------

  @Get('realtime')
  @RequirePermission('realtime.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Realtime settings and published tables' })
  realtime(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string): Promise<RealtimeDto> {
    return this.service.realtime(org.id, projectId);
  }

  @Put('realtime/enable')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('realtime.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Turn Realtime on' })
  enableRealtime(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<RealtimeDto> {
    return this.service.enableRealtime(org, user.id, projectId, ctx);
  }

  @Put('realtime/disable')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('realtime.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Turn Realtime off and remove its triggers' })
  disableRealtime(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<RealtimeDto> {
    return this.service.disableRealtime(org, user.id, projectId, ctx);
  }

  @Put('realtime/tables')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('realtime.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Choose the tables that publish changes (plan limit applies)' })
  setTables(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: SetRealtimeTablesDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<RealtimeDto> {
    return this.service.setRealtimeTables(org, user.id, projectId, dto, ctx);
  }

  @Get('realtime/usage')
  @RequirePermission('realtime.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Connections against the plan, and the state of the change source' })
  usage(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string): Promise<RealtimeUsageDto> {
    return this.service.realtimeUsage(org.id, projectId);
  }
}
