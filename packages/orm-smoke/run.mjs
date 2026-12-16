// Dev-only. Usage: node run.mjs <projectId>
// Runs through BOTH pooler ports of a real project: psql, node-postgres, Prisma, Drizzle.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const projectId = process.argv[2];
if (!projectId) throw new Error('Usage: node run.mjs <projectId>');
const require = createRequire(import.meta.url);

const url = (mode) =>
  execFileSync(
    'pnpm',
    ['--silent', '--filter', '@pg-pilot/api', 'dev:instance-url', projectId, `--mode=${mode}`],
    {
      encoding: 'utf8',
      shell: process.platform === 'win32', // pnpm is a .cmd shim on Windows; no user input is interpolated
    },
  )
    .trim()
    .split('\n')
    .pop();

const urls = { pooled: url('pooled'), session: url('session') };
// The dev certificate is self-signed: encrypt, but do not verify the chain.
const tls = { rejectUnauthorized: false };
const clean = (u) => u.replace(/[?&]sslmode=require/, '');
const results = [];
const report = (port, tool, detail) => results.push({ port, tool, detail });

const { Pool } = require('pg');
for (const [mode, uri] of Object.entries(urls)) {
  const port = new URL(uri).port;

  // psql (only when installed)
  try {
    const out = execFileSync(
      'psql',
      [uri.replace('sslmode=require', 'sslmode=require'), '-tAc', 'SELECT version()'],
      {
        encoding: 'utf8',
        env: { ...process.env, PGSSLMODE: 'require' },
      },
    );
    report(port, 'psql', out.trim().slice(0, 40));
  } catch (error) {
    report(
      port,
      'psql',
      error.code === 'ENOENT'
        ? 'skipped (psql not installed)'
        : `FAILED ${error.message.split('\n')[0]}`,
    );
  }

  // node-postgres
  const pool = new Pool({ connectionString: clean(uri), ssl: tls, max: 2 });
  const { rows } = await pool.query('SELECT version() AS v, current_user AS u');
  report(port, 'node-postgres', `${rows[0].u}: ${rows[0].v.slice(0, 20)}`);
  await pool.end();

  // Drizzle
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const { sql } = await import('drizzle-orm');
  const dpool = new Pool({ connectionString: clean(uri), ssl: tls, max: 2 });
  const db = drizzle(dpool);
  const result = await db.execute(sql`SELECT 1 + 1 AS two`);
  report(port, 'drizzle', `1 + 1 = ${result.rows[0].two}`);
  await dpool.end();
}

// Prisma: migrate deploy through the SESSION string, queries through the POOLED string.
const direct = `${urls.session}${urls.session.includes('?') ? '&' : '?'}sslaccept=accept_invalid_certs`;
const out = execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
  encoding: 'utf8',
  env: { ...process.env, DIRECT_URL: direct },
  shell: process.platform === 'win32',
});
report(
  new URL(urls.session).port,
  'prisma migrate deploy',
  /applied|No pending/.exec(out)?.[0] ?? 'ok',
);
execFileSync('pnpm', ['exec', 'prisma', 'generate'], {
  env: { ...process.env, DIRECT_URL: direct },
  shell: process.platform === 'win32',
  stdio: 'ignore',
});
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: clean(urls.pooled), ssl: tls }),
});
await prisma.smokeItem.create({ data: { name: 'through the pooler' } });
report(
  new URL(urls.pooled).port,
  'prisma query',
  `${await prisma.smokeItem.count()} row(s) in SmokeItem`,
);
await prisma.$disconnect();

console.table(results);
