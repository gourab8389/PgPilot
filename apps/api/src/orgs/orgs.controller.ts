import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Patch, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { RequireVerifiedEmail } from '../auth/guards/verified-email.guard';
import { ACCESS_COOKIE_AUTH, BEARER_AUTH } from '../auth/swagger-auth';
import {
  CreateOrgDto,
  DeleteOrgDto,
  OrgDetailDto,
  OrgSummaryDto,
  TransferOwnershipDto,
  UpdateOrgDto,
} from './dto/org.dto';
import { MembersService } from './members.service';
import { MAX_TEAM_ORGS_PER_USER } from './orgs.constants';
import { OrgsService } from './orgs.service';
import { CurrentOrg } from './rbac/org-context';
import type { OrgContext } from './rbac/org-context';
import { OrgScoped, RequirePermission } from './rbac/permissions.guard';

/** Routes that are not tied to a single organization. */
@ApiTags('organizations')
@ApiCookieAuth(ACCESS_COOKIE_AUTH)
@ApiBearerAuth(BEARER_AUTH)
@Controller('orgs')
export class OrgsController {
  constructor(private readonly orgs: OrgsService) {}

  @Post()
  @RequireVerifiedEmail()
  @ApiOperation({
    summary: 'Create a team organization',
    description: `The caller becomes OWNER. Requires a verified email address. At most ${MAX_TEAM_ORGS_PER_USER} team organizations per user.`,
  })
  @ApiCreatedResponse({ type: OrgSummaryDto })
  @ApiConflictResponse({ description: 'Slug already taken' })
  @ApiForbiddenResponse({ description: 'Team organization limit reached' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOrgDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<OrgSummaryDto> {
    return this.orgs.create(user.id, dto, ctx);
  }

  @Get()
  @ApiOperation({ summary: 'Organizations you belong to, with your role' })
  @ApiOkResponse({ type: [OrgSummaryDto] })
  list(@CurrentUser() user: AuthenticatedUser): Promise<OrgSummaryDto[]> {
    return this.orgs.listForUser(user.id);
  }
}

/** Routes scoped to one organization (:orgId is its UUID or slug). */
@ApiTags('organizations')
@OrgScoped()
@Controller('orgs/:orgId')
export class OrgController {
  constructor(
    private readonly orgs: OrgsService,
    private readonly members: MembersService,
  ) {}

  @Get()
  @RequirePermission('org.read')
  @ApiOperation({ summary: 'Organization details with your role and permissions' })
  @ApiOkResponse({ type: OrgDetailDto })
  get(@CurrentOrg() org: OrgContext): Promise<OrgDetailDto> {
    return this.orgs.detail(org);
  }

  @Patch()
  @RequirePermission('org.update')
  @ApiOperation({ summary: 'Rename the organization or change its slug' })
  @ApiOkResponse({ type: OrgDetailDto })
  @ApiConflictResponse({ description: 'Slug already taken' })
  update(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateOrgDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<OrgDetailDto> {
    return this.orgs.update(org, user.id, dto, ctx);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('org.delete')
  @ApiOperation({ summary: 'Delete a team organization (soft delete, OWNER only)' })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'Personal organization, or confirmName mismatch' })
  remove(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DeleteOrgDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.orgs.remove(org, user.id, dto, ctx);
  }

  @Post('transfer-ownership')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('org.transfer')
  @ApiOperation({ summary: 'Make another member OWNER; you become ADMIN' })
  @ApiOkResponse({ type: OrgDetailDto })
  @ApiBadRequestResponse({
    description: 'Personal organization, or target is you/already an owner',
  })
  transferOwnership(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TransferOwnershipDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<OrgDetailDto> {
    return this.orgs.transferOwnership(org, user.id, dto, ctx);
  }

  @Post('leave')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('org.read')
  @ApiOperation({ summary: 'Leave the organization (not allowed for the last OWNER)' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'You are the last owner' })
  leave(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.members.leave(org, user.id, ctx);
  }
}
