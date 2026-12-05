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
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { RequireVerifiedEmail } from '../auth/guards/verified-email.guard';
import { ACCESS_COOKIE_AUTH, BEARER_AUTH } from '../auth/swagger-auth';
import { RATE_LIMITS } from '../throttling/throttling.module';
import {
  AcceptedInvitationDto,
  CreateInvitationDto,
  InvitationDto,
  InvitationPreviewDto,
  InvitationTokenDto,
} from './dto/invitation.dto';
import { InvitationsService } from './invitations.service';
import { MAX_PENDING_INVITATIONS_PER_ORG } from './orgs.constants';
import { CurrentOrg } from './rbac/org-context';
import type { OrgContext } from './rbac/org-context';
import { OrgScoped, RequirePermission } from './rbac/permissions.guard';

@ApiTags('invitations')
@OrgScoped()
@Controller('orgs/:orgId/invitations')
export class OrgInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post()
  @Throttle(RATE_LIMITS.createInvitation)
  @RequirePermission('member.invite')
  @RequireVerifiedEmail()
  @ApiOperation({
    summary: 'Invite someone by email',
    description: `Emails a link to {APP_URL}/accept-invite. Only an OWNER may invite an ADMIN; OWNER cannot be invited. Max ${MAX_PENDING_INVITATIONS_PER_ORG} pending invitations.`,
  })
  @ApiCreatedResponse({ type: InvitationDto })
  @ApiConflictResponse({ description: 'Already a member, already invited, or limit reached' })
  @ApiTooManyRequestsResponse({ description: '20 requests per minute per user' })
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateInvitationDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<InvitationDto> {
    return this.invitations.create(org, user.id, dto, ctx);
  }

  @Get()
  @RequirePermission('invitation.manage')
  @ApiOperation({ summary: 'List pending invitations' })
  @ApiOkResponse({ type: [InvitationDto] })
  list(@CurrentOrg() org: OrgContext): Promise<InvitationDto[]> {
    return this.invitations.listPending(org.id);
  }

  @Delete(':invitationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('invitation.manage')
  @ApiOperation({ summary: 'Revoke a pending invitation' })
  @ApiNoContentResponse()
  revoke(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.invitations.revoke(org, user.id, invitationId, ctx);
  }

  @Post(':invitationId/resend')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.resendInvitation)
  @RequirePermission('invitation.manage')
  @ApiOperation({ summary: 'Resend with a new link and a fresh 7-day expiry' })
  @ApiOkResponse({ type: InvitationDto })
  @ApiTooManyRequestsResponse({ description: '5 requests per minute per user' })
  resend(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<InvitationDto> {
    return this.invitations.resend(org, user.id, invitationId, ctx);
  }
}

/** Invitation routes for the invitee (not scoped to an organization they belong to yet). */
@ApiTags('invitations')
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Public()
  @Throttle(RATE_LIMITS.invitationPreview)
  @Get('preview')
  @ApiOperation({
    summary: 'Preview an invitation from its token',
    description: 'Public. Returns only the organization name, role and inviter name.',
  })
  @ApiOkResponse({ type: InvitationPreviewDto })
  @ApiNotFoundResponse({ description: 'Unknown, expired, revoked or used invitation' })
  @ApiTooManyRequestsResponse({ description: '10 requests per minute per IP' })
  preview(@Query() query: InvitationTokenDto): Promise<InvitationPreviewDto> {
    return this.invitations.preview(query.token);
  }

  @Post('accept')
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth(ACCESS_COOKIE_AUTH)
  @ApiBearerAuth(BEARER_AUTH)
  @ApiOperation({
    summary: 'Accept an invitation',
    description: "Your account's email must match the invited email.",
  })
  @ApiOkResponse({ type: AcceptedInvitationDto })
  @ApiForbiddenResponse({ description: 'Invitation was sent to a different email address' })
  @ApiGoneResponse({ description: 'Invitation expired, revoked or already used' })
  @ApiConflictResponse({ description: 'Already a member' })
  accept(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: InvitationTokenDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<AcceptedInvitationDto> {
    return this.invitations.accept(user.id, dto.token, ctx);
  }
}
