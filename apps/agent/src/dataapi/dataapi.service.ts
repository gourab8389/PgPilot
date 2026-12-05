import { createHash, createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  GRANT_OPERATIONS,
  SCHEMA_NAME_PATTERN,
  type AgentDataApiSpec,
  type AgentDataApiStatus,
  type AgentTableGrants,
  type GrantOperation,
} from '@pg-pilot/types';
import { escapeIdentifier, escapeLiteral } from 'pg';
import { AgentError } from '../common/agent-error';
import { KeyedMutex } from '../common/keyed-mutex';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { DockerService, LABEL_KIND, LABEL_MANAGED } from '../docker/docker.service';
import { isHostPortFree, pickPort } from '../docker/ports';
import { POSTGREST_IMAGE } from '../docker/images';
import { InstancesService } from '../instances/instances.service';
import { ident, ownerRoleName, withClient } from '../instances/tenant';

export const LABEL_DATAAPI = 'spernix.dataapi';
const LABEL_DATAAPI_CONFIG = 'spernix.dataapi.config';
export const dataApiContainerName = (id: string) => `spernix-dataapi-${id}`;

/** The namespaced database roles of a project. Clients never see these names. */
export function dataApiRoles(base: string) {
  return {
    anon: `${base}_anon`,
    authenticated: `${base}_auth`,
    service: `${base}_svc`,
    connector: `${base}_pgrst`,
  };
}
export type NamespacedRoles = ReturnType<typeof dataApiRoles>;

const SCHEMA_TABLES_SQL = `
  SELECT n.nspname AS schema, c.relname AS "table", c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
         (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
         EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'spx_rt_notify' AND NOT t.tgisinternal) AS realtime,
         c.oid::regclass::text AS qualified
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = ANY($1) AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
   ORDER BY n.nspname, c.relname`;

/**
 * PostgREST per project: namespaced roles and grants, and one hardened container that the
 * gateway starts on demand. Everything is idempotent and goes through validated identifiers.
 */
@Injectable()
export class DataApiService {
  private readonly lock = new KeyedMutex();

  constructor(
    private readonly docker: DockerService,
    private readonly instances: InstancesService,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  /** Password of the connector role: derived, so the agent keeps no state and nothing is logged. */
  private connectorPassword(id: string): string {
    return createHmac('sha256', this.env.AGENT_SHARED_SECRET)
      .update(`dataapi-connector:${id}`)
      .digest('base64url')
      .slice(0, 40);
  }

  private async admin(id: string) {
    const backend = await this.instances.backendOf(id);
    const connection = {
      port: backend.port,
      password: backend.adminPassword,
      database: backend.databaseName,
    };
    return { backend, connection, roles: dataApiRoles(backend.roleName) };
  }

  private async requireQuotaWritable(connection: {
    port: number;
    password: string;
    database: string;
  }) {
    await withClient(connection, async (c) => {
      const guarded = await c.query(
        "SELECT to_regclass('spernix_quota.state') IS NOT NULL AS present",
      );
      if (
        guarded.rows[0]?.present &&
        (await c.query('SELECT 1 FROM spernix_quota.state WHERE id=true')).rowCount
      )
        throw AgentError.conflict(
          'Storage limit reached. Increase quota or free space before changing Data API grants.',
        );
    });
  }

  private validSchemas(schemas: string[]): string[] {
    for (const schema of schemas) {
      if (
        !SCHEMA_NAME_PATTERN.test(schema) ||
        schema.startsWith('pg_') ||
        schema === 'information_schema'
      ) {
        throw AgentError.badRequest('Invalid schema name');
      }
    }
    return [...new Set(schemas)];
  }

  // --- roles and grants ---------------------------------------------------------------------------------

  private async ensureRoles(id: string, spec: AgentDataApiSpec): Promise<void> {
    const { backend, connection, roles } = await this.admin(id);
    await this.requireQuotaWritable(connection);
    const owner = ownerRoleName(backend.roleName);
    const schemas = this.validSchemas(spec.exposedSchemas);
    await withClient(connection, async (client) => {
      const exists = async (name: string) =>
        (await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount === 1;
      for (const [key, name] of Object.entries(roles)) {
        if (await exists(name)) continue;
        if (key === 'connector') {
          await client.query(
            `CREATE ROLE ${ident(name)} LOGIN NOINHERIT NOBYPASSRLS CONNECTION LIMIT ${this.sizing(spec).pool + 2} PASSWORD ${escapeLiteral(this.connectorPassword(id))}`,
          );
        } else {
          await client.query(
            `CREATE ROLE ${ident(name)} NOLOGIN NOINHERIT ${key === 'service' ? 'BYPASSRLS' : 'NOBYPASSRLS'}`,
          );
        }
      }
      await client.query(
        `ALTER ROLE ${ident(roles.connector)} CONNECTION LIMIT ${this.sizing(spec).pool + 2}`,
      );
      await client.query(
        `ALTER ROLE ${ident(roles.connector)} PASSWORD ${escapeLiteral(this.connectorPassword(id))}`,
      );
      // Time limits: a public key must not be able to hold a connection for long.
      await client.query(`ALTER ROLE ${ident(roles.anon)} SET statement_timeout = '8s'`);
      await client.query(`ALTER ROLE ${ident(roles.authenticated)} SET statement_timeout = '15s'`);
      await client.query(`ALTER ROLE ${ident(roles.service)} SET statement_timeout = '30s'`);

      const database = ident(backend.databaseName);
      for (const name of Object.values(roles)) {
        await client.query(`GRANT CONNECT ON DATABASE ${database} TO ${ident(name)}`);
      }
      // The connector can only SET ROLE to the three; it inherits nothing from them.
      for (const name of [roles.anon, roles.authenticated, roles.service]) {
        await client.query(
          `GRANT ${ident(name)} TO ${ident(roles.connector)} WITH INHERIT FALSE, SET TRUE`,
        );
      }

      // Helpers for policies: clients cannot name the namespaced roles, so policies read the
      // public role and user from the request claims instead (see docs/decisions/data-api-realtime.md).
      await client.query('CREATE SCHEMA IF NOT EXISTS auth');
      await client.query(
        `CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$`,
      );
      await client.query(
        `CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT auth.jwt() ->> 'spx_role' $f$`,
      );
      await client.query(
        `CREATE OR REPLACE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT auth.jwt() ->> 'sub' $f$`,
      );
      const everyone = [roles.anon, roles.authenticated, roles.service, owner]
        .map((n) => ident(n))
        .join(', ');
      await client.query(`GRANT USAGE ON SCHEMA auth TO ${everyone}`);
      await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO ${everyone}`);

      for (const schema of schemas) {
        const present = await client.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [
          schema,
        ]);
        if (present.rowCount !== 1) continue;
        const s = escapeIdentifier(schema);
        const all = `${ident(roles.anon)}, ${ident(roles.authenticated)}, ${ident(roles.service)}`;
        await client.query(`GRANT USAGE ON SCHEMA ${s} TO ${all}`);
        await client.query(`GRANT ALL ON ALL TABLES IN SCHEMA ${s} TO ${ident(roles.service)}`);
        await client.query(`GRANT ALL ON ALL SEQUENCES IN SCHEMA ${s} TO ${ident(roles.service)}`);
        // Functions are callable through the API only where EXECUTE was granted on purpose.
        await client.query(`REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA ${s} FROM PUBLIC`);
        await client.query(
          `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${s} TO ${ident(roles.service)}`,
        );
        const forOwner = `ALTER DEFAULT PRIVILEGES FOR ROLE ${ident(owner)} IN SCHEMA ${s}`;
        await client.query(`${forOwner} GRANT ALL ON TABLES TO ${ident(roles.service)}`);
        await client.query(`${forOwner} GRANT ALL ON SEQUENCES TO ${ident(roles.service)}`);
        await client.query(`${forOwner} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`);
        await client.query(`${forOwner} GRANT EXECUTE ON FUNCTIONS TO ${ident(roles.service)}`);
      }
    });
  }

  async tables(id: string, schemas: string[]): Promise<AgentTableGrants[]> {
    const { connection, roles } = await this.admin(id);
    const list = this.validSchemas(schemas);
    return withClient(connection, async (client) => {
      const rows = (await client.query(SCHEMA_TABLES_SQL, [list])).rows as {
        schema: string;
        table: string;
        rls: boolean;
        forced: boolean;
        policies: number;
        realtime: boolean;
        qualified: string;
      }[];
      const out: AgentTableGrants[] = [];
      for (const row of rows) {
        const ops = async (role: string): Promise<GrantOperation[]> => {
          const result: GrantOperation[] = [];
          for (const op of GRANT_OPERATIONS) {
            const found = await client.query(
              `SELECT has_table_privilege($1, $2::regclass, $3) AS ok`,
              [role, row.qualified, op.toUpperCase()],
            );
            if (found.rows[0]?.ok) result.push(op);
          }
          return result;
        };
        out.push({
          schema: row.schema,
          table: row.table,
          rlsEnabled: row.rls,
          rlsForced: row.forced,
          policyCount: row.policies,
          anon: await ops(roles.anon),
          authenticated: await ops(roles.authenticated),
          realtime: row.realtime,
        });
      }
      return out;
    });
  }

  /** Sets exactly these operations for the role on the table (everything else is revoked). */
  async setGrants(
    id: string,
    schemas: string[],
    schema: string,
    table: string,
    role: 'anon' | 'authenticated',
    operations: GrantOperation[],
  ): Promise<void> {
    const { connection, roles } = await this.admin(id);
    await this.requireQuotaWritable(connection);
    if (!this.validSchemas(schemas).includes(schema)) {
      throw AgentError.badRequest('The schema is not exposed by the Data API');
    }
    await withClient(connection, async (client) => {
      const found = await client.query(
        `SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r','p','v','m','f')`,
        [schema, table],
      );
      if (found.rowCount !== 1) throw AgentError.notFound('Table not found');
      // Serial and identity columns: INSERT also needs USAGE on the sequence behind them.
      const sequences = await client.query<{ name: string }>(
        `SELECT quote_ident(sn.nspname) || '.' || quote_ident(s.relname) AS name
           FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
           JOIN pg_namespace sn ON sn.oid = s.relnamespace
          WHERE d.refobjid = $1::oid AND d.deptype IN ('a', 'i')`,
        [found.rows[0].oid],
      );
      const target = `${escapeIdentifier(schema)}.${escapeTableName(table)}`;
      const who = ident(role === 'anon' ? roles.anon : roles.authenticated);
      await client.query('BEGIN');
      try {
        await client.query(`REVOKE ALL ON TABLE ${target} FROM ${who}`);
        const wanted = GRANT_OPERATIONS.filter((op) => operations.includes(op));
        if (wanted.length > 0) {
          await client.query(
            `GRANT ${wanted.map((op) => op.toUpperCase()).join(', ')} ON TABLE ${target} TO ${who}`,
          );
        }
        for (const { name } of sequences.rows) {
          await client.query(
            wanted.includes('insert')
              ? `GRANT USAGE ON SEQUENCE ${name} TO ${who}`
              : `REVOKE USAGE ON SEQUENCE ${name} FROM ${who}`,
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
    await this.reload(id);
  }

  /** Turns row level security on for one table of an exposed schema. */
  async enableRls(id: string, schemas: string[], schema: string, table: string): Promise<void> {
    const { connection } = await this.admin(id);
    if (!this.validSchemas(schemas).includes(schema)) {
      throw AgentError.badRequest('The schema is not exposed by the Data API');
    }
    await withClient(connection, async (client) => {
      const found = await client.query(
        `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r','p')`,
        [schema, table],
      );
      if (found.rowCount !== 1) throw AgentError.notFound('Table not found');
      await client.query(enableRlsStatement(schema, table));
    });
    await this.reload(id);
  }

  /** PostgREST rereads its schema cache when told to over its LISTEN channel. */
  async reload(id: string): Promise<void> {
    const { connection } = await this.admin(id);
    await withClient(connection, async (client) => {
      await client.query(`NOTIFY pgrst, 'reload schema'`);
    });
  }

  // --- the container ------------------------------------------------------------------------------------

  private async find(id: string) {
    return this.docker.findContainer({ [LABEL_MANAGED]: 'true', [LABEL_DATAAPI]: id });
  }

  private async hostPort(containerId: string): Promise<number | null> {
    const info = await this.docker.inspect(containerId);
    const binding = info.HostConfig.PortBindings?.['3000/tcp'] as
      { HostPort?: string }[] | undefined;
    const port = Number(binding?.[0]?.HostPort);
    return Number.isInteger(port) && port > 0 ? port : null;
  }

  async status(id: string): Promise<AgentDataApiStatus> {
    const found = await this.find(id);
    if (!found) return { status: 'DISABLED', port: null, statusMessage: null };
    const running = found.State === 'running';
    return {
      status: running ? 'RUNNING' : 'IDLE_STOPPED',
      port: running ? await this.hostPort(found.Id) : null,
      statusMessage: null,
    };
  }

  /** Roles and grants, then the container: created, restarted when its config changed, started. */
  async ensure(id: string, spec: AgentDataApiSpec): Promise<AgentDataApiStatus> {
    return this.lock.run(id, async () => {
      await this.ensureRoles(id, spec);
      const { backend, roles } = await this.admin(id);
      const schemas = this.validSchemas(spec.exposedSchemas);
      const config = createHash('sha256')
        .update(
          JSON.stringify([
            schemas,
            spec.maxRows,
            spec.internalSecret,
            backend.containerName,
            backend.databaseName,
            this.sizing(spec),
            'rts1',
          ]),
        )
        .digest('hex');

      let existing = await this.find(id);
      if (existing && existing.Labels[LABEL_DATAAPI_CONFIG] !== config) {
        await this.docker.removeContainer(existing.Id);
        existing = undefined;
      }
      if (!existing) await this.create(id, config, backend, roles, spec, schemas);
      else if (existing.State !== 'running') await this.docker.start(existing.Id);
      return this.waitReady(id);
    });
  }

  /** CPU and pool size per tier (env: DATAAPI_CPUS_*, DATAAPI_POOL_*). */
  private sizing(spec: AgentDataApiSpec): { cpus: number; pool: number } {
    const dedicated = spec.tier === 'DEDICATED';
    return {
      cpus: dedicated ? this.env.DATAAPI_CPUS_DEDICATED : this.env.DATAAPI_CPUS_STARTER,
      pool: dedicated ? this.env.DATAAPI_POOL_DEDICATED : this.env.DATAAPI_POOL_STARTER,
    };
  }

  private async create(
    id: string,
    config: string,
    backend: { containerName: string; databaseName: string },
    roles: NamespacedRoles,
    spec: AgentDataApiSpec,
    schemas: string[],
  ): Promise<void> {
    await this.docker.ensureImage(POSTGREST_IMAGE);
    await this.docker.ensureNetwork(this.env.DATA_NETWORK);
    const port = await this.allocatePort();
    const memory = this.env.DATAAPI_MEMORY_MB * 1024 * 1024;
    const uri = `postgres://${roles.connector}:${this.connectorPassword(id)}@${backend.containerName}:5432/${backend.databaseName}`;
    const container = await this.docker.call(() =>
      this.docker.docker.createContainer({
        name: dataApiContainerName(id),
        Image: POSTGREST_IMAGE,
        Env: [
          `PGRST_DB_URI=${uri}`,
          `PGRST_DB_SCHEMAS=${schemas.join(',')}`,
          `PGRST_DB_ANON_ROLE=${roles.anon}`,
          `PGRST_DB_MAX_ROWS=${spec.maxRows}`,
          `PGRST_JWT_SECRET=${spec.internalSecret}`,
          // The Haskell runtime must not spawn a thread per host core inside a CPU quota (it thrashes).
          `GHCRTS=-N${Math.max(1, Math.ceil(this.sizing(spec).cpus))}`,
          'PGRST_SERVER_HOST=0.0.0.0',
          'PGRST_SERVER_PORT=3000',
          `PGRST_DB_POOL=${this.sizing(spec).pool}`,
          'PGRST_DB_POOL_ACQUISITION_TIMEOUT=10',
          'PGRST_LOG_LEVEL=error',
        ],
        Labels: {
          [LABEL_MANAGED]: 'true',
          [LABEL_KIND]: 'dataapi',
          [LABEL_DATAAPI]: id,
          [LABEL_DATAAPI_CONFIG]: config,
        },
        ExposedPorts: { '3000/tcp': {} },
        HostConfig: {
          NetworkMode: this.env.DATA_NETWORK,
          // Loopback only, used by the gateway running on this host.
          PortBindings: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
          ReadonlyRootfs: true,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
          Privileged: false,
          PidsLimit: 128,
          Memory: memory,
          MemorySwap: memory,
          NanoCpus: Math.round(this.sizing(spec).cpus * 1e9),
          RestartPolicy: { Name: 'unless-stopped' },
          LogConfig: { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } },
        },
      }),
    );
    await this.docker.start(container.id);
  }

  private async allocatePort(): Promise<number> {
    const used = await this.docker.usedHostPorts();
    const range = { start: this.env.PORT_RANGE_START, end: this.env.PORT_RANGE_END };
    for (let attempt = 0; attempt < 20; attempt++) {
      const port = pickPort(range, used);
      if (port === undefined) break;
      if (await isHostPortFree(port)) return port;
      used.add(port);
    }
    throw AgentError.unavailable('No free port in the configured range');
  }

  private async waitReady(id: string): Promise<AgentDataApiStatus> {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const current = await this.status(id);
      if (current.status === 'RUNNING' && current.port) {
        try {
          const response = await fetch(`http://127.0.0.1:${current.port}/`, {
            signal: AbortSignal.timeout(2000),
          });
          if (response.status < 500) return current;
        } catch {
          // not accepting connections yet
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return {
      status: 'FAILED',
      port: null,
      statusMessage: 'The Data API did not become ready in time',
    };
  }

  async stop(id: string): Promise<AgentDataApiStatus> {
    return this.lock.run(id, async () => {
      const found = await this.find(id);
      if (found) await this.docker.stop(found.Id);
      return this.status(id);
    });
  }

  async start(id: string): Promise<AgentDataApiStatus> {
    return this.lock.run(id, async () => {
      const found = await this.find(id);
      if (!found) throw AgentError.notFound('The Data API is not enabled');
      if (found.State !== 'running') await this.docker.start(found.Id);
      return this.waitReady(id);
    });
  }

  /**
   * Removes the container. With `dropRoles` (project deletion) the namespaced roles go too: they
   * are cluster-global, so they must not outlive the project.
   */
  async remove(id: string, dropRoles: boolean): Promise<void> {
    await this.lock.run(id, async () => {
      const found = await this.find(id);
      if (found) await this.docker.removeContainer(found.Id);
      if (!dropRoles) return;
      let context;
      try {
        context = await this.admin(id);
      } catch (error) {
        if (error instanceof AgentError && error.status === 404) return;
        throw error;
      }
      await withClient(context.connection, async (client) => {
        for (const name of Object.values(context.roles)) {
          if (
            (await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount === 1
          ) {
            await client.query(`DROP OWNED BY ${ident(name)}`);
            await client.query(`DROP ROLE ${ident(name)}`);
          }
        }
      });
    });
  }
}

/** The exact statement run for "enable RLS". Identifiers are quoted, never interpolated raw. */
export function enableRlsStatement(schema: string, table: string): string {
  return `ALTER TABLE ${escapeIdentifier(schema)}.${escapeTableName(table)} ENABLE ROW LEVEL SECURITY`;
}

function escapeTableName(name: string): string {
  // Table names are user data, so they are quoted (and validated against the catalog first).
  return `"${name.replace(/"/g, '""')}"`;
}
