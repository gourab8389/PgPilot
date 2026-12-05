import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogDto, AuditLogQueryDto } from './dto/audit-log.dto';
import { CursorPage, toCursorPage } from './dto/common.dto';

@Injectable()
export class AuditLogsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Organization audit trail, newest first, optionally filtered by action and actor. */
  async list(orgId: string, query: AuditLogQueryDto): Promise<CursorPage<AuditLogDto>> {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        organizationId: orgId,
        ...(query.action ? { action: query.action } : {}),
        ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
      },
      include: { actor: { select: { id: true, name: true, email: true } } },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    return toCursorPage(
      rows,
      query.limit,
      (row) => row.id,
      (row) => ({
        id: row.id,
        action: row.action,
        actor: row.actor,
        targetType: row.targetType,
        targetId: row.targetId,
        metadata: row.metadata,
        ip: row.ip,
        userAgent: row.userAgent,
        createdAt: row.createdAt,
      }),
    );
  }
}
