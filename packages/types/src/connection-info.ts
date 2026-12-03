/**
 * Connection strings for a project, in every format the Connect tab shows. Pure functions, so
 * the API (which has the real password) and tests share one implementation.
 */

export const CONNECTION_FORMATS = [
  'uri',
  'psql',
  'env',
  'prisma',
  'drizzle',
  'typeorm',
  'nodePostgres',
  'sqlalchemy',
  'jdbc',
] as const;
export type ConnectionFormat = (typeof CONNECTION_FORMATS)[number];

export const CONNECTION_MODES = ['pooled', 'session'] as const;
export type ConnectionMode = (typeof CONNECTION_MODES)[number];

export const CONNECTION_FORMAT_LABELS: Record<ConnectionFormat, string> = {
  uri: 'URI',
  psql: 'psql',
  env: '.env',
  prisma: 'Prisma',
  drizzle: 'Drizzle',
  typeorm: 'TypeORM',
  nodePostgres: 'node-postgres',
  sqlalchemy: 'SQLAlchemy',
  jdbc: 'JDBC',
};

/** Shown in place of the password until it is revealed. */
export const PASSWORD_PLACEHOLDER = '[YOUR-PASSWORD]';

export interface ConnectionParams {
  host: string;
  pooledPort: number;
  sessionPort: number;
  database: string;
  role: string;
  /** Null renders the placeholder instead of a real password. */
  password: string | null;
}

export type ConnectionStrings = Record<ConnectionFormat, string>;
export type ConnectionInfoStrings = Record<ConnectionMode, ConnectionStrings>;

/** encodeURIComponent, plus the characters it leaves alone but shells and parsers may not. */
export function encodeUrlPart(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function uri(params: ConnectionParams, port: number, query: string): string {
  const password = params.password === null ? PASSWORD_PLACEHOLDER : encodeUrlPart(params.password);
  return (
    `postgresql://${encodeUrlPart(params.role)}:${password}@${params.host}:${port}/` +
    `${encodeUrlPart(params.database)}?${query}`
  );
}

function forMode(params: ConnectionParams, mode: ConnectionMode): ConnectionStrings {
  const port = mode === 'pooled' ? params.pooledPort : params.sessionPort;
  const url = uri(params, port, 'sslmode=require');
  const quoted = JSON.stringify(url);
  const pooledUrl = uri(params, params.pooledPort, 'pgbouncer=true&sslmode=require');
  const directUrl = uri(params, params.sessionPort, 'sslmode=require');
  const jdbcPassword =
    params.password === null ? PASSWORD_PLACEHOLDER : encodeUrlPart(params.password);

  return {
    uri: url,
    psql: `psql ${quoted}`,
    env: `DATABASE_URL=${quoted}`,
    prisma: [
      '# .env',
      `DATABASE_URL=${JSON.stringify(pooledUrl)}`,
      `DIRECT_URL=${JSON.stringify(directUrl)}`,
      '',
      '# Use DATABASE_URL (pooled) at runtime and DIRECT_URL (session) for `prisma migrate`.',
    ].join('\n'),
    drizzle: [
      "import { drizzle } from 'drizzle-orm/node-postgres';",
      "import { Pool } from 'pg';",
      '',
      `const pool = new Pool({ connectionString: ${quoted} });`,
      'export const db = drizzle(pool);',
    ].join('\n'),
    typeorm: [
      "import { DataSource } from 'typeorm';",
      '',
      'export const dataSource = new DataSource({',
      "  type: 'postgres',",
      `  url: ${quoted},`,
      '  ssl: true,',
      '});',
    ].join('\n'),
    nodePostgres: [
      "import { Pool } from 'pg';",
      '',
      `const pool = new Pool({ connectionString: ${quoted} });`,
      "const { rows } = await pool.query('SELECT version()');",
    ].join('\n'),
    sqlalchemy: [
      'from sqlalchemy import create_engine',
      '',
      `engine = create_engine(${JSON.stringify(url.replace('postgresql://', 'postgresql+psycopg2://'))})`,
    ].join('\n'),
    jdbc:
      `jdbc:postgresql://${params.host}:${port}/${encodeUrlPart(params.database)}` +
      `?user=${encodeUrlPart(params.role)}&password=${jdbcPassword}&sslmode=require`,
  };
}

/** Pooled (transaction mode) and session ("direct") strings in every format. */
export function buildConnectionStrings(params: ConnectionParams): ConnectionInfoStrings {
  return { pooled: forMode(params, 'pooled'), session: forMode(params, 'session') };
}
