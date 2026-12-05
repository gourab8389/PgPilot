import { Injectable, Logger } from '@nestjs/common';
import type { RequestContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type { AuditAction } from '@pg-pilot/types';

// The list of actions is shared with the web app (audit log filters and labels).
export type { AuditAction } from '@pg-pilot/types';

export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  organizationId?: string | null;
  targetType: string;
  targetId: string;
  /** Ids, roles, emails, names and slugs only. Never passwords, tokens or hashes of them. */
  metadata?: Record<string, string | number | boolean | null>;
  ctx: RequestContext;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Writes an audit entry. Failures are logged, never thrown, so auditing cannot break a request. */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          action: entry.action,
          actorUserId: entry.actorUserId ?? null,
          organizationId: entry.organizationId ?? null,
          targetType: entry.targetType,
          targetId: entry.targetId,
          metadata: entry.metadata ?? {},
          ip: entry.ctx.ip,
          userAgent: entry.ctx.userAgent,
        },
      });
    } catch (error) {
      this.logger.error(
        {
          requestId: entry.ctx.requestId,
          action: entry.action,
          err: error instanceof Error ? error.message : String(error),
        },
        'Failed to write audit log',
      );
    }
  }
}
