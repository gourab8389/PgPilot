import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { CurrentOrg, type OrgContext } from '../orgs/rbac/org-context';
import { RequireVerifiedEmail } from '../auth/guards/verified-email.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { ArchiveService } from './archive.service';
import { ArchiveRuleDto } from './dto';
const uuid = new ParseUUIDPipe();
@ApiTags('archive rules')
@OrgScoped()
@RequireVerifiedEmail()
@Controller('orgs/:orgId/projects/:projectId/archive-rules')
export class ArchiveController {
  constructor(private readonly service: ArchiveService) {}
  @Get()
  @RequirePermission('archive.read')
  @ApiOperation({ summary: 'List archive rules with next UTC slot and last result' })
  list(@CurrentOrg() org: OrgContext, @Param('projectId') project: string) {
    return this.service.list(org.id, project);
  }
  @Post('preview')
  @HttpCode(200)
  @RequirePermission('archive.manage')
  @ApiOperation({
    summary: 'Preview FK-expanded age selection and obtain a short-lived configuration receipt',
  })
  preview(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Body() body: ArchiveRuleDto,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.preview(org, project, body, user.id, ctx);
  }
  @Post()
  @RequirePermission('archive.manage')
  @ApiOperation({
    summary: 'Create a previewed rule; MOVE needs exact source name and backup acknowledgement',
  })
  create(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Body() body: ArchiveRuleDto,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.create(org, project, body, user.id, ctx);
  }
  @Get(':ruleId')
  @RequirePermission('archive.read')
  @ApiOperation({ summary: 'Read one archive rule' })
  get(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
  ) {
    return this.service.get(org.id, project, id);
  }
  @Patch(':ruleId')
  @RequirePermission('archive.manage')
  @ApiOperation({
    summary: 'Replace rule configuration with a fresh preview and MOVE confirmation',
  })
  update(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
    @Body() body: ArchiveRuleDto,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.update(org, project, id, body, user.id, ctx);
  }
  @Delete(':ruleId')
  @HttpCode(204)
  @RequirePermission('archive.manage')
  @ApiOperation({ summary: 'Delete a rule and request cancellation of its active runs' })
  remove(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.remove(org.id, project, id, user.id, ctx);
  }
  @Post(':ruleId/dry-run')
  @HttpCode(200)
  @RequirePermission('archive.manage')
  @ApiOperation({ summary: 'Preview a saved rule at a single fixed UTC cutoff' })
  dry(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.dryRun(org, project, id, user.id, ctx);
  }
  @Post(':ruleId/run-now')
  @HttpCode(202)
  @RequirePermission('archive.manage')
  @ApiOperation({ summary: 'Enqueue a rule run through the normal transfer engine' })
  run(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.runNow(org.id, project, id, user.id);
  }
  @Post(':ruleId/pause')
  @HttpCode(200)
  @RequirePermission('archive.manage')
  @ApiOperation({ summary: 'Pause future archive runs' })
  pause(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.pause(org.id, project, id, false, user.id, ctx);
  }
  @Post(':ruleId/resume')
  @HttpCode(200)
  @RequirePermission('archive.manage')
  @ApiOperation({ summary: 'Resume archive runs and reset consecutive failures' })
  resume(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.service.pause(org.id, project, id, true, user.id, ctx);
  }
  @Get(':ruleId/runs')
  @RequirePermission('archive.read')
  @ApiOperation({ summary: 'List scheduled DataTransfer runs and report identifiers' })
  runs(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') project: string,
    @Param('ruleId', uuid) id: string,
  ) {
    return this.service.runs(org.id, project, id);
  }
}
