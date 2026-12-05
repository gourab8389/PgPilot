import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { CurrentOrg } from '../orgs/rbac/org-context';
import type { OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { RATE_LIMITS } from '../throttling/throttling.module';
import { NoStoreInterceptor } from './no-store.interceptor';
import { CredentialsService } from './credentials.service';
import { ApiKeysDto, ConfirmProjectNameDto, ConnectionInfoDto } from './dto/credentials.dto';

const PROJECT_PARAM = ApiParam({
  name: 'projectId',
  description: 'Project ref (20 characters), id (UUID) or slug',
});
const NOT_ACTIVE = ApiConflictResponse({ description: 'The project is not ACTIVE' });

/** Connection strings and API keys. Every response is uncacheable. */
@ApiTags('credentials')
@OrgScoped()
@Controller('orgs/:orgId/projects/:projectId')
@UseInterceptors(NoStoreInterceptor)
export class CredentialsController {
  constructor(private readonly credentials: CredentialsService) {}

  @Get('connection')
  @RequirePermission('project.credentials.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({ summary: 'Connection details and strings with the password masked' })
  @ApiOkResponse({ type: ConnectionInfoDto })
  connection(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
  ): Promise<ConnectionInfoDto> {
    return this.credentials.connection(org, projectId);
  }

  @Post('connection/reveal')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.reveal)
  @RequirePermission('project.credentials.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({
    summary: 'Connection strings with the real password',
    description: 'Rate limited to 10 per minute per user and recorded in the audit log.',
  })
  @ApiOkResponse({ type: ConnectionInfoDto })
  revealConnection(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<ConnectionInfoDto> {
    return this.credentials.revealConnection(org, user.id, projectId, ctx);
  }

  @Post('connection/rotate-password')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('project.credentials.rotate')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({
    summary: 'Reset the database password',
    description: 'Existing connections are dropped. Requires the exact project name.',
  })
  @ApiOkResponse({ type: ConnectionInfoDto })
  rotatePassword(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: ConfirmProjectNameDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<ConnectionInfoDto> {
    return this.credentials.rotatePassword(org, user.id, projectId, dto, ctx);
  }

  @Get('api-keys')
  @RequirePermission('project.credentials.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({ summary: 'Anon key in full, service_role key masked, project URL' })
  @ApiOkResponse({ type: ApiKeysDto })
  apiKeys(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
  ): Promise<ApiKeysDto> {
    return this.credentials.apiKeys(org, projectId);
  }

  @Post('api-keys/reveal')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.reveal)
  @RequirePermission('project.credentials.read')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({
    summary: 'Reveal the service_role key',
    description: 'Rate limited to 10 per minute per user and recorded in the audit log.',
  })
  @ApiOkResponse({ type: ApiKeysDto })
  revealApiKeys(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<ApiKeysDto> {
    return this.credentials.revealApiKeys(org, user.id, projectId, ctx);
  }

  @Post('api-keys/rotate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('project.credentials.rotate')
  @PROJECT_PARAM
  @NOT_ACTIVE
  @ApiOperation({
    summary: 'Rotate the JWT secret: both keys change and the old ones stop working',
    description: 'Requires the exact project name.',
  })
  @ApiOkResponse({ type: ApiKeysDto })
  rotateApiKeys(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: ConfirmProjectNameDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<ApiKeysDto> {
    return this.credentials.rotateApiKeys(org, user.id, projectId, dto, ctx);
  }
}
