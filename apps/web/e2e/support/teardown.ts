import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { Client } from 'pg';

/**
 * Runs once after the browser tests: deletes the projects the tests created, through the
 * normal deprovision flow (`pnpm dev:purge-projects`, one organization at a time). Only
 * organizations of test users (pw-*@example.com) are touched. Set KEEP_TEST_PROJECTS=1 to skip.
 */
export default async function globalTeardown(): Promise<void> {
  if (process.env.KEEP_TEST_PROJECTS === '1') return;
  const envFile = resolve(__dirname, '../../../api/.env');
  const fromFile = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  const url = process.env.DATABASE_URL ?? fromFile.DATABASE_URL;
  if (!url) return;

  const client = new Client({ connectionString: url });
  await client.connect();
  let slugs: string[] = [];
  try {
    const { rows } = await client.query<{ slug: string }>(
      `SELECT DISTINCT o.slug
         FROM projects p
         JOIN organizations o ON o.id = p.organization_id
         JOIN users u ON u.id = p.created_by_id
        WHERE u.email LIKE 'pw-%@example.com' AND p.status <> 'DELETED'`,
    );
    slugs = rows.map((row) => row.slug);
  } finally {
    await client.end();
  }

  const root = resolve(__dirname, '../../../..');
  for (const slug of slugs) {
    try {
      execFileSync('pnpm', ['--silent', 'dev:purge-projects', '--yes', `--org=${slug}`], {
        cwd: root,
        stdio: 'ignore',
        shell: process.platform === 'win32',
        timeout: 10 * 60_000,
      });
    } catch {
      console.warn(`Could not purge the test projects of organization ${slug}`);
    }
  }
  console.log(`Purged test projects of ${slugs.length} organization(s).`);
}
