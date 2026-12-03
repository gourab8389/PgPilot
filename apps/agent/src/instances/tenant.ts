import { AGENT_IDENTIFIER_PATTERN } from '@pg-pilot/types';
import { Client, escapeIdentifier, escapeLiteral } from 'pg';
import { AgentError } from '../common/agent-error';
import { scramSha256Verifier } from '@pg-pilot/types/agent-signing';
import { IDLE_IN_TRANSACTION_SESSION_TIMEOUT, STATEMENT_TIMEOUT } from './tuning';

/** Superuser the agent uses inside every cluster it runs. Tenants never get superuser. */
export const ADMIN_ROLE = 'spernix_admin';

const RESERVED_NAMES = new Set(['postgres', 'template0', 'template1', 'public', ADMIN_ROLE]);

/** Tenant database/role names: the shared pattern, minus built-in and reserved names. */
export function isSafeIdentifier(name: string): boolean {
  return (
    AGENT_IDENTIFIER_PATTERN.test(name) && !RESERVED_NAMES.has(name) && !name.startsWith('pg_')
  );
}

/** Quotes a validated identifier. Throws rather than quoting anything unexpected. */
export function ident(name: string): string {
  if (!isSafeIdentifier(name)) throw new Error('Refusing to use an unsafe identifier');
  return escapeIdentifier(name);
}

/**
 * The role that owns the project's database and everything in it. The login role (what clients
 * connect as) is a member and runs as this role through `ALTER ROLE ... SET role`, so SQL cannot
 * ALTER the login role: PostgreSQL only lets a role change its own password, and the current
 * role is the owner, which cannot log in.
 */
export const ownerRoleName = (role: string) => `${role.slice(0, 38)}_o`;

/** Stored as the COMMENT of a tenant's role and database: the cluster is the source of truth. */
export function instanceMarker(instanceId: string): string {
  return `spernix.instance=${instanceId}`;
}

export interface Connection {
  port: number;
  password: string;
  database?: string;
}

export async function withClient<T>(
  connection: Connection,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    host: '127.0.0.1',
    port: connection.port,
    user: ADMIN_ROLE,
    password: connection.password,
    database: connection.database ?? 'postgres',
    connectionTimeoutMillis: 5000,
    statement_timeout: 30_000,
  });
  // Without a listener, a dropped connection would crash the process.
  client.on('error', () => undefined);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** True when the server answers SELECT 1. */
export async function selectOne(connection: Connection): Promise<boolean> {
  try {
    return await withClient(connection, async (client) => {
      const result = await client.query<{ ok: number }>('SELECT 1 AS ok');
      return result.rows[0]?.ok === 1;
    });
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until SELECT 1 succeeds (the first start of a new cluster runs initdb first). */
export async function waitUntilReady(connection: Connection, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await selectOne(connection))) {
    if (Date.now() > deadline) throw AgentError.failed('Postgres did not become ready in time');
    await sleep(1000);
  }
}

/** Nobody but the admin may connect to the maintenance databases. Safe to repeat. */
export async function hardenCluster(client: Client): Promise<void> {
  for (const database of ['postgres', 'template1']) {
    await client.query(
      `REVOKE CONNECT, TEMPORARY ON DATABASE ${escapeIdentifier(database)} FROM PUBLIC`,
    );
  }
}

export interface TenantSpec {
  databaseName: string;
  roleName: string;
  password: string;
  maxConnections: number;
}

export interface Tenant {
  databaseName: string | null;
  roleName: string | null;
  allowConnections: boolean;
  canLogin: boolean;
}

/**
 * Creates or converges the tenant's role and database. Idempotent: objects already carrying
 * this instance's marker are updated (password, limits, enabled); names used by anything else
 * are a conflict. Objects created by this call are dropped again if a later step fails.
 */
export async function ensureTenant(
  client: Client,
  instanceId: string,
  spec: TenantSpec,
): Promise<void> {
  const marker = instanceMarker(instanceId);
  const role = ident(spec.roleName);
  const database = ident(spec.databaseName);
  const owner = ident(ownerRoleName(spec.roleName));
  const limit = Math.trunc(spec.maxConnections);
  const verifier = escapeLiteral(scramSha256Verifier(spec.roleName, spec.password));
  let createdRole = false;
  let createdDatabase = false;

  try {
    const existingRole = await client.query<{ comment: string | null }>(
      `SELECT shobj_description(oid, 'pg_authid') AS comment FROM pg_roles WHERE rolname = $1`,
      [spec.roleName],
    );
    await client.query('BEGIN');
    if (existingRole.rows[0]) {
      if (existingRole.rows[0].comment !== marker) {
        throw AgentError.conflict('Role name is already used by another instance');
      }
      await client.query(
        `ALTER ROLE ${role} WITH LOGIN PASSWORD ${verifier} CONNECTION LIMIT ${limit}`,
      );
    } else {
      await client.query(
        `CREATE ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION ` +
          `NOBYPASSRLS PASSWORD ${verifier} CONNECTION LIMIT ${limit}`,
      );
      await client.query(`COMMENT ON ROLE ${role} IS ${escapeLiteral(marker)}`);
      createdRole = true;
    }
    await client.query(`ALTER ROLE ${role} SET statement_timeout = '${STATEMENT_TIMEOUT}'`);
    await client.query(
      `ALTER ROLE ${role} SET idle_in_transaction_session_timeout = '${IDLE_IN_TRANSACTION_SESSION_TIMEOUT}'`,
    );
    // The owner role: no login, no privileges beyond its own objects.
    const ownerExists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [
      ownerRoleName(spec.roleName),
    ]);
    if (!ownerExists.rows[0]) {
      await client.query(
        `CREATE ROLE ${owner} WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
      );
      await client.query(`COMMENT ON ROLE ${owner} IS ${escapeLiteral(`${marker}.owner`)}`);
    }
    const guarded = await client.query(
      `SELECT 1 FROM pg_db_role_setting WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=$1) AND setrole=0 AND 'default_transaction_read_only=on'=ANY(setconfig)`,
      [spec.databaseName],
    );
    if (!guarded.rowCount) {
      await client.query(`GRANT ${owner} TO ${role}`);
      await client.query(`ALTER ROLE ${role} SET role TO ${owner}`);
    }
    await client.query('COMMIT');

    const existingDatabase = await client.query<{ comment: string | null; owner: string }>(
      `SELECT shobj_description(oid, 'pg_database') AS comment, pg_get_userbyid(datdba) AS owner
         FROM pg_database WHERE datname = $1`,
      [spec.databaseName],
    );
    const found = existingDatabase.rows[0];
    if (found) {
      // A crash between CREATE DATABASE and COMMENT leaves it unmarked but owned by our role.
      const ours =
        found.comment === marker ||
        (found.comment === null &&
          (found.owner === spec.roleName || found.owner === ownerRoleName(spec.roleName)));
      if (!ours) throw AgentError.conflict('Database name is already used by another instance');
    } else {
      // CREATE DATABASE cannot run inside a transaction block.
      await client.query(`CREATE DATABASE ${database} OWNER ${owner}`);
      createdDatabase = true;
    }
    await client.query(`ALTER DATABASE ${database} OWNER TO ${owner}`);
    await client.query(`COMMENT ON DATABASE ${database} IS ${escapeLiteral(marker)}`);
    await client.query(`REVOKE CONNECT, TEMPORARY ON DATABASE ${database} FROM PUBLIC`);
    await client.query(`ALTER DATABASE ${database} WITH ALLOW_CONNECTIONS true`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    await dropTenant(client, {
      databaseName: createdDatabase ? spec.databaseName : null,
      roleName: createdRole ? spec.roleName : null,
      allowConnections: false,
      canLogin: false,
    }).catch(() => undefined);
    throw error;
  }
}

/** Finds the role and database carrying this instance's marker. */
export async function findTenant(client: Client, instanceId: string): Promise<Tenant | undefined> {
  const marker = instanceMarker(instanceId);
  const database = await client.query<{ datname: string; datallowconn: boolean }>(
    `SELECT datname, datallowconn FROM pg_database WHERE shobj_description(oid, 'pg_database') = $1`,
    [marker],
  );
  const role = await client.query<{ rolname: string; rolcanlogin: boolean }>(
    `SELECT rolname, rolcanlogin FROM pg_roles WHERE shobj_description(oid, 'pg_authid') = $1`,
    [marker],
  );
  const db = database.rows[0];
  const r = role.rows[0];
  if (!db && !r) return undefined;
  return {
    databaseName: db?.datname ?? null,
    roleName: r?.rolname ?? null,
    allowConnections: db?.datallowconn ?? false,
    canLogin: r?.rolcanlogin ?? false,
  };
}

async function terminateSessions(client: Client, tenant: Tenant): Promise<void> {
  await client.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE pid <> pg_backend_pid() AND (datname = $1 OR usename = $2)`,
    [tenant.databaseName, tenant.roleName],
  );
}

/** Pause (refuse new connections and end current ones) or resume a tenant. */
/**
 * Sets a new password (as a SCRAM verifier) on the tenant's role and ends its sessions, so
 * nothing keeps using the old one.
 */
export async function rotateTenantPassword(
  client: Client,
  tenant: Tenant,
  password: string,
): Promise<void> {
  if (!tenant.roleName) throw AgentError.notFound('Role not found');
  const verifier = escapeLiteral(scramSha256Verifier(tenant.roleName, password));
  await client.query(`ALTER ROLE ${ident(tenant.roleName)} WITH PASSWORD ${verifier}`);
  await client.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE pid <> pg_backend_pid() AND usename = $1`,
    [tenant.roleName],
  );
}

export async function setTenantEnabled(
  client: Client,
  tenant: Tenant,
  enabled: boolean,
): Promise<void> {
  if (tenant.databaseName) {
    await client.query(
      `ALTER DATABASE ${ident(tenant.databaseName)} WITH ALLOW_CONNECTIONS ${enabled}`,
    );
  }
  if (tenant.roleName) {
    await client.query(
      `ALTER ROLE ${ident(tenant.roleName)} WITH ${enabled ? 'LOGIN' : 'NOLOGIN'}`,
    );
  }
  if (!enabled) await terminateSessions(client, tenant);
}

export async function dropTenant(client: Client, tenant: Tenant): Promise<void> {
  await terminateSessions(client, tenant);
  if (tenant.databaseName) {
    await client.query(`DROP DATABASE IF EXISTS ${ident(tenant.databaseName)} WITH (FORCE)`);
  }
  if (tenant.roleName) {
    await client.query(`DROP ROLE IF EXISTS ${ident(tenant.roleName)}`);
    await client.query(`DROP ROLE IF EXISTS ${ident(ownerRoleName(tenant.roleName))}`);
  }
}

/**
 * Projects created before the owner role existed own their objects as the login role. Moves
 * them to the owner role (a no-op when already done). Runs inside the project's database.
 */
export async function moveObjectsToOwner(connection: Connection, roleName: string): Promise<void> {
  await withClient(connection, async (client) => {
    await client.query('SET default_transaction_read_only=off');
    await client.query(`REASSIGN OWNED BY ${ident(roleName)} TO ${ident(ownerRoleName(roleName))}`);
    const reserved = await client.query(
      "SELECT pg_get_userbyid(nspowner)=current_user AS trusted FROM pg_namespace WHERE nspname='spernix_quota'",
    );
    if (reserved.rows[0] && !reserved.rows[0].trusted)
      throw AgentError.conflict('Reserved quota schema must be owned by the agent administrator');
    await client.query(
      'CREATE SCHEMA IF NOT EXISTS spernix_quota; REVOKE ALL ON SCHEMA spernix_quota FROM PUBLIC',
    );
  });
}
