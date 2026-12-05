import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema';
import { PrismaService } from '../prisma/prisma.service';

// Never orphan engine data, retained backups/exports, or running restores. Related metadata
// cascades only after deprovisioning and artifact cleanup have removed physical resources.
const CANDIDATES = `SELECT p.id FROM projects p
 WHERE p.status = 'DELETED' AND p.deleted_at < $1
 AND NOT EXISTS (SELECT 1 FROM project_instances i WHERE i.project_id = p.id)
 AND NOT EXISTS (SELECT 1 FROM buckets b WHERE b.project_id = p.id AND b.status <> 'DELETED')
 AND NOT EXISTS (SELECT 1 FROM storage_keys k WHERE k.project_id = p.id AND k.revoked_at IS NULL)
 AND NOT EXISTS (SELECT 1 FROM backups b WHERE b.project_id = p.id AND
   (b.storage_key IS NOT NULL OR b.status IN ('PENDING','RUNNING')))
 AND NOT EXISTS (SELECT 1 FROM exports e WHERE e.project_id = p.id AND
   (e.storage_key IS NOT NULL OR e.status IN ('PENDING','RUNNING')))
 AND NOT EXISTS (SELECT 1 FROM restore_jobs r WHERE
   (r.source_project_id = p.id OR r.target_project_id = p.id) AND r.status IN ('PENDING','RUNNING'))
 ORDER BY p.deleted_at LIMIT 500`;

@Injectable()
export class MetadataRetentionService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService<Env, true>) {}

  async purge(options: { dryRun?: boolean; now?: Date } = {}) {
    const days = this.config.get('PROJECT_METADATA_RETENTION_DAYS', { infer: true });
    const cutoff = new Date((options.now ?? new Date()).getTime() - days * 86_400_000);
    const dryRun = options.dryRun ?? this.config.get('PROJECT_METADATA_PURGE_DRY_RUN', { infer: true });
    const rows = await this.prisma.$queryRawUnsafe<{ id: string }[]>(dryRun
      ? CANDIDATES
      : `WITH candidates AS (${CANDIDATES} FOR UPDATE SKIP LOCKED)
         DELETE FROM projects p USING candidates c WHERE p.id = c.id RETURNING p.id`, cutoff);
    return { dryRun, cutoff, eligible: rows.length, removed: dryRun ? 0 : rows.length };
  }
}
