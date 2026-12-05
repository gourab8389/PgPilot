import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { MembershipRole } from '../generated/prisma/client';
import type { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSavedQueryDto, SavedQueryDto, UpdateSavedQueryDto } from './dto/query.dto';
import { QueryService } from './query.service';

const include = { createdBy: { select: { name: true } } } as const;

/** Saved queries: private to their creator unless shared with the project. */
@Injectable()
export class SavedQueriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queries: QueryService,
  ) {}

  async list(org: OrgContext, userId: string, projectRef: string): Promise<SavedQueryDto[]> {
    const project = await this.queries.project(org.id, projectRef);
    const rows = await this.prisma.savedQuery.findMany({
      where: { projectId: project.id, OR: [{ createdById: userId }, { shared: true }] },
      include,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return rows.map((row) => toDto(row, userId));
  }

  async create(
    org: OrgContext,
    userId: string,
    projectRef: string,
    dto: CreateSavedQueryDto,
  ): Promise<SavedQueryDto> {
    const project = await this.queries.project(org.id, projectRef);
    const row = await this.prisma.savedQuery.create({
      data: {
        projectId: project.id,
        createdById: userId,
        name: dto.name.trim(),
        sqlText: dto.sqlText,
        shared: dto.shared ?? false,
      },
      include,
    });
    return toDto(row, userId);
  }

  /** Only the creator edits a saved query (including the share switch). */
  async update(
    org: OrgContext,
    userId: string,
    projectRef: string,
    id: string,
    dto: UpdateSavedQueryDto,
  ): Promise<SavedQueryDto> {
    const existing = await this.visible(org, userId, projectRef, id);
    if (existing.createdById !== userId) {
      throw new ForbiddenException('Only the creator can change a saved query');
    }
    const row = await this.prisma.savedQuery.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.sqlText !== undefined ? { sqlText: dto.sqlText } : {}),
        ...(dto.shared !== undefined ? { shared: dto.shared } : {}),
      },
      include,
    });
    return toDto(row, userId);
  }

  /** The creator may delete their own; OWNER and ADMIN may also delete shared queries. */
  async remove(org: OrgContext, userId: string, projectRef: string, id: string): Promise<void> {
    const existing = await this.visible(org, userId, projectRef, id);
    const moderator = org.role === MembershipRole.OWNER || org.role === MembershipRole.ADMIN;
    if (existing.createdById !== userId && !(existing.shared && moderator)) {
      throw new ForbiddenException('Only the creator can delete this saved query');
    }
    await this.prisma.savedQuery.delete({ where: { id } });
  }

  /** Another person's private query does not exist as far as the caller can tell. */
  private async visible(org: OrgContext, userId: string, projectRef: string, id: string) {
    const project = await this.queries.project(org.id, projectRef);
    const row = await this.prisma.savedQuery.findFirst({
      where: {
        id,
        projectId: project.id,
        OR: [{ createdById: userId }, { shared: true }],
      },
    });
    if (!row) throw new NotFoundException('Saved query not found');
    return row;
  }
}

function toDto(
  row: {
    id: string;
    name: string;
    sqlText: string;
    shared: boolean;
    createdById: string;
    createdAt: Date;
    updatedAt: Date;
    createdBy: { name: string };
  },
  userId: string,
): SavedQueryDto {
  return {
    id: row.id,
    name: row.name,
    sqlText: row.sqlText,
    shared: row.shared,
    own: row.createdById === userId,
    createdByName: row.createdBy.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
