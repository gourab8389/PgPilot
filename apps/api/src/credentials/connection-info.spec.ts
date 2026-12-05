import {
  buildConnectionStrings,
  CONNECTION_FORMATS,
  encodeUrlPart,
  PASSWORD_PLACEHOLDER,
  type ConnectionParams,
} from '@pg-pilot/types';

const params = (password: string | null): ConnectionParams => ({
  host: 'db.example.com',
  pooledPort: 6543,
  sessionPort: 5432,
  database: 'spx_db_abc',
  role: 'spx_u_abc',
  password,
});

/** Every character that has special meaning in URLs, shells or JDBC. */
const NASTY = 'p@ss:w/rd?x#y%z&=+ ;\'"!$`\\ (é)';

describe('connection strings', () => {
  it('builds every format for both modes', () => {
    const all = buildConnectionStrings(params('secret'));
    for (const mode of ['pooled', 'session'] as const) {
      expect(Object.keys(all[mode]).sort()).toEqual([...CONNECTION_FORMATS].sort());
      for (const format of CONNECTION_FORMATS) expect(all[mode][format]).toContain('secret');
    }
  });

  it('uses the pooled port for pooled and the session port for session', () => {
    const all = buildConnectionStrings(params('x'));
    expect(all.pooled.uri).toBe(
      'postgresql://spx_u_abc:x@db.example.com:6543/spx_db_abc?sslmode=require',
    );
    expect(all.session.uri).toBe(
      'postgresql://spx_u_abc:x@db.example.com:5432/spx_db_abc?sslmode=require',
    );
  });

  it('masks the password with a placeholder when none is given', () => {
    const all = buildConnectionStrings(params(null));
    for (const mode of ['pooled', 'session'] as const) {
      for (const format of CONNECTION_FORMATS) {
        expect(all[mode][format]).toContain(PASSWORD_PLACEHOLDER);
      }
    }
  });

  it('URI: round-trips a password with @ : / ? # % and more', () => {
    const { uri } = buildConnectionStrings(params(NASTY)).pooled;
    const url = new URL(uri);
    expect(decodeURIComponent(url.password)).toBe(NASTY);
    expect(url.username).toBe('spx_u_abc');
    expect(url.hostname).toBe('db.example.com');
    expect(url.port).toBe('6543');
    expect(url.pathname).toBe('/spx_db_abc');
    expect(url.searchParams.get('sslmode')).toBe('require');
    // Nothing that could end the userinfo early or start a query is left raw.
    const userinfo = uri.slice('postgresql://'.length, uri.indexOf('@db.example.com'));
    expect(userinfo).not.toMatch(/[@/?#\s'"`]/);
  });

  it('psql, .env, Drizzle, TypeORM and node-postgres embed the same encoded URI', () => {
    const all = buildConnectionStrings(params(NASTY)).session;
    const encoded = encodeUrlPart(NASTY);
    expect(all.psql).toBe(`psql ${JSON.stringify(all.uri)}`);
    expect(all.env).toBe(`DATABASE_URL=${JSON.stringify(all.uri)}`);
    for (const format of ['drizzle', 'typeorm', 'nodePostgres'] as const) {
      expect(all[format]).toContain(JSON.stringify(all.uri));
      expect(all[format]).toContain(encoded);
    }
    // psql's argument stays inside double quotes with no shell-active characters in it.
    expect(JSON.parse(all.psql.slice('psql '.length))).toBe(all.uri);
    expect(all.uri).not.toMatch(/[$`\\!'"]/);
  });

  it('Prisma: pooled DATABASE_URL has pgbouncer=true, DIRECT_URL is the session string', () => {
    const { prisma } = buildConnectionStrings(params(NASTY)).pooled;
    const lines = Object.fromEntries(
      prisma
        .split('\n')
        .filter((line) => /^[A-Z_]+=/.test(line))
        .map((line) => {
          const index = line.indexOf('=');
          return [line.slice(0, index), JSON.parse(line.slice(index + 1)) as string];
        }),
    );
    const pooled = new URL(lines.DATABASE_URL!);
    const direct = new URL(lines.DIRECT_URL!);
    expect(pooled.port).toBe('6543');
    expect(pooled.searchParams.get('pgbouncer')).toBe('true');
    expect(pooled.searchParams.get('sslmode')).toBe('require');
    expect(direct.port).toBe('5432');
    expect(direct.searchParams.has('pgbouncer')).toBe(false);
    expect(decodeURIComponent(pooled.password)).toBe(NASTY);
    expect(decodeURIComponent(direct.password)).toBe(NASTY);
    expect(buildConnectionStrings(params(NASTY)).session.prisma).toBe(prisma);
  });

  it('SQLAlchemy: psycopg2 driver prefix and the encoded password', () => {
    const { sqlalchemy } = buildConnectionStrings(params(NASTY)).pooled;
    const literal = /create_engine\((".*")\)/.exec(sqlalchemy)![1]!;
    const url = new URL(
      (JSON.parse(literal) as string).replace('postgresql+psycopg2', 'postgresql'),
    );
    expect(decodeURIComponent(url.password)).toBe(NASTY);
    expect(sqlalchemy).toContain('postgresql+psycopg2://');
  });

  it('JDBC: user and password are encoded query parameters', () => {
    const { jdbc } = buildConnectionStrings(params(NASTY)).session;
    expect(jdbc.startsWith('jdbc:postgresql://db.example.com:5432/spx_db_abc?')).toBe(true);
    const query = new URLSearchParams(jdbc.slice(jdbc.indexOf('?') + 1));
    expect(query.get('user')).toBe('spx_u_abc');
    expect(query.get('password')).toBe(NASTY);
    expect(query.get('sslmode')).toBe('require');
  });

  it('encodeUrlPart also encodes characters encodeURIComponent leaves alone', () => {
    expect(encodeUrlPart("!'()*")).toBe('%21%27%28%29%2A');
    expect(encodeUrlPart('a-b_c.d~e')).toBe('a-b_c.d~e');
  });
});
