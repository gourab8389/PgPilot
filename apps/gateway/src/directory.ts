/* eslint-disable @typescript-eslint/no-explicit-any */
import { Pool } from 'pg';
import { SecretBox } from '@pg-pilot/types/secret-box';
import { defaultStoragePolicies, type ProjectTier, type StoragePolicies } from '@pg-pilot/types';
import type { GatewayEnv } from './env';

export interface ProjectInfo {
  projectId: string;
  ref: string;
  status: string;
  tier: ProjectTier;
  extraQuotaGb?: number;
  quotaReadOnly?: boolean;
  instanceId: string | null;
  /** Login role of the project database: the base of the namespaced Data API roles. */
  roleName: string | null;
  agentUrl: string | null;
  /** The project's JWT secret: verifies anon, service_role and authenticated tokens. */
  jwtSecret: string;
  dataApi: {
    enabled: boolean;
    exposedSchemas: string[];
    maxRows: number;
    corsOrigins: string[];
    internalSecret: string | null;
  };
  realtime: { enabled: boolean; tables: string[] };
  loadedAt: number;
}

/** The part of ProjectDirectory the gateway uses (tests pass a fake one). */
export type DirectoryLike = Pick<
  ProjectDirectory,
  'get' | 'invalidate' | 'publicBucket' | 'dataApiTargets' | 'ping' | 'close'
> &
  Partial<Pick<ProjectDirectory, 'storageBucket' | 'storageAudit' | 'storageBuckets'>>;

export interface StorageBucketInfo {
  id: string;
  projectId: string;
  organizationId: string;
  name: string;
  backendName: string;
  public: boolean;
  sizeLimitBytes: number | null;
  maxFileSizeBytes: number | null;
  allowedMimeTypes: string[];
  policies: StoragePolicies;
}

const QUERY = `
  SELECT p.id, p.ref, p.status, p.tier, p.extra_quota_gb, p.quota_read_only, i.id AS instance_id, i.role_name, n.agent_url,
         s.jwt_secret_ciphertext, s.jwt_secret_key_id,
         d.enabled AS d_enabled, d.exposed_schemas, d.max_rows, d.cors_origins,
         d.internal_secret_ciphertext, d.internal_secret_key_id,
         r.enabled AS r_enabled, r.published_tables
    FROM projects p
    LEFT JOIN project_instances i ON i.project_id = p.id
    LEFT JOIN nodes n ON n.id = i.node_id
    LEFT JOIN project_secrets s ON s.project_id = p.id
    LEFT JOIN project_data_apis d ON d.project_id = p.id
    LEFT JOIN project_realtime r ON r.project_id = p.id
   WHERE p.ref = $1 AND p.deleted_at IS NULL`;

/**
 * Project metadata the gateway needs, read from the platform database
 * and cached for a few seconds, so a rotated key stops working within that time. A Redis
 * message (`gw:invalidate`) drops the cache entry immediately.
 * The database role also needs INSERT on audit_logs for redacted storage events.
 */
export class ProjectDirectory {
  private readonly pool: Pool;
  private readonly box: SecretBox;
  private readonly cache = new Map<string, ProjectInfo | null>();

  constructor(private readonly env: GatewayEnv) {
    this.pool = new Pool({ connectionString: env.DATABASE_URL, max: 5 });
    this.pool.on('error', () => undefined);
    this.box = new SecretBox(env.SECRETS_ENCRYPTION_KEY);
  }

  invalidate(ref?: string): void {
    if (ref) this.cache.delete(ref);
    else this.cache.clear();
  }

  async storageBucket(projectId: string, name: string): Promise<StorageBucketInfo | null> {
    const { rows } = await this.pool.query(
      `SELECT b.*, p.organization_id FROM buckets b JOIN projects p ON p.id=b.project_id
      WHERE b.project_id=$1 AND b.name=$2 AND b.status='ACTIVE' AND p.deleted_at IS NULL`,
      [projectId, name],
    );
    const b = rows[0];
    if (!b) return null;
    const policies = defaultStoragePolicies();
    const rules = await this.pool.query(
      'SELECT operation, rule FROM bucket_policies WHERE bucket_id=$1',
      [b.id],
    );
    for (const row of rules.rows) policies[row.operation as keyof StoragePolicies] = row.rule;
    return {
      id: b.id,
      projectId,
      organizationId: b.organization_id,
      name: b.name,
      backendName: b.backend_name,
      public: b.public,
      sizeLimitBytes: b.size_limit_bytes === null ? null : Number(b.size_limit_bytes),
      maxFileSizeBytes: b.max_file_size_bytes === null ? null : Number(b.max_file_size_bytes),
      allowedMimeTypes: b.allowed_mime_types,
      policies,
    };
  }

  async storageBuckets(projectId: string): Promise<string[]> {
    const result = await this.pool.query(
      "SELECT backend_name FROM buckets WHERE project_id=$1 AND status='ACTIVE'",
      [projectId],
    );
    return result.rows.map((b) => b.backend_name as string);
  }

  async storageAudit(
    bucket: StorageBucketInfo,
    action: string,
    metadata: Record<string, number | string>,
  ) {
    // Payload-free events. Public reads are aggregated elsewhere, never persisted one row per GET.
    await this.pool.query(
      `INSERT INTO audit_logs (id,organization_id,action,target_type,target_id,metadata,created_at)
      VALUES (gen_random_uuid(),$1,$2,'bucket',$3,$4,now())`,
      [bucket.organizationId, action, bucket.id, JSON.stringify(metadata)],
    );
  }

  async get(ref: string): Promise<ProjectInfo | null> {
    const cached = this.cache.get(ref);
    if (
      cached !== undefined &&
      (cached === null || Date.now() - cached.loadedAt < this.env.SECRET_CACHE_TTL_MS)
    ) {
      return cached;
    }
    const { rows } = await this.pool.query(QUERY, [ref]);
    const row = rows[0] as Record<string, any> | undefined;
    if (!row || !row.jwt_secret_ciphertext) {
      // Unknown refs are remembered briefly too, so probing cannot hammer the database.
      this.cache.set(ref, null);
      setTimeout(() => this.cache.get(ref) === null && this.cache.delete(ref), 2000).unref();
      return null;
    }
    const info: ProjectInfo = {
      projectId: row.id,
      ref: row.ref,
      status: row.status,
      tier: row.tier,
      extraQuotaGb: row.extra_quota_gb,
      quotaReadOnly: row.quota_read_only === true,
      instanceId: row.instance_id,
      roleName: row.role_name,
      agentUrl: row.agent_url,
      jwtSecret: this.box.open(
        { ciphertext: row.jwt_secret_ciphertext, keyId: row.jwt_secret_key_id },
        `jwt:${row.id}`,
      ),
      dataApi: {
        enabled: row.d_enabled === true,
        exposedSchemas: row.exposed_schemas ?? ['public'],
        maxRows: row.max_rows ?? 1000,
        corsOrigins: row.cors_origins ?? [],
        internalSecret: row.internal_secret_ciphertext
          ? this.box.open(
              { ciphertext: row.internal_secret_ciphertext, keyId: row.internal_secret_key_id },
              `dataapi:${row.id}`,
            )
          : null,
      },
      realtime: { enabled: row.r_enabled === true, tables: row.published_tables ?? [] },
      loadedAt: Date.now(),
    };
    this.cache.set(ref, info);
    return info;
  }

  /** A public bucket by its friendly name, for /storage/v1/object/public. */
  async publicBucket(projectId: string, name: string): Promise<{ backendName: string } | null> {
    const { rows } = await this.pool.query(
      `SELECT backend_name FROM buckets WHERE project_id = $1 AND name = $2 AND status = 'ACTIVE' AND public = true`,
      [projectId, name],
    );
    return rows[0] ? { backendName: rows[0].backend_name as string } : null;
  }

  /** Enabled Data APIs, so the idle sweeper also covers instances started before a gateway restart. */
  async dataApiTargets(): Promise<{ instanceId: string; agentUrl: string }[]> {
    const { rows } = await this.pool.query(
      `SELECT i.id AS instance_id, n.agent_url FROM project_data_apis d
         JOIN project_instances i ON i.project_id = d.project_id JOIN nodes n ON n.id = i.node_id
        WHERE d.enabled = true`,
    );
    return rows.map((row) => ({
      instanceId: row.instance_id as string,
      agentUrl: row.agent_url as string,
    }));
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
