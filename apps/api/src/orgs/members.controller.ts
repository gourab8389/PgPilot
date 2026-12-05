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
  Query,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { CursorPage, CursorPageQueryDto } from './dto/common.dto';
import { MemberDto, MemberPageDto, UpdateMemberRoleDto } from './dto/member.dto';
import { MembersService } from './members.service';
import { CurrentOrg } from './rbac/org-context';
import type { OrgContext } from './rbac/org-context';
import { OrgScoped, RequirePermission } from './rbac/permissions.guard';

@ApiTags('members')
@OrgScoped()
@Controller('orgs/:orgId/members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermission('member.read')
  @ApiOperation({ summary: 'List members (cursor pagination)' })
  @ApiOkResponse({ type: MemberPageDto })
  list(
    @CurrentOrg() org: OrgContext,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<MemberDto>> {
    return this.members.list(org.id, query);
  }

  @Patch(':userId')
  @RequirePermission('member.update_role')
  @ApiOperation({
    summary: "Change a member's role",
    description:
      'Nobody can change their own role; ADMIN cannot modify OWNER/ADMIN; only OWNER grants or revokes ADMIN/OWNER; at least one OWNER must remain.',
  })
  @ApiOkResponse({ type: MemberDto })
  @ApiConflictResponse({ description: 'Would leave the organization without an owner' })
  changeRole(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateMemberRoleDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<MemberDto> {
    return this.members.changeRole(org, user.id, userId, dto.role, ctx);
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('member.remove')
  @ApiOperation({ summary: 'Remove a member (same hierarchy rules as role changes)' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'Would leave the organization without an owner' })
  remove(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.members.remove(org, user.id, userId, ctx);
  }
}
