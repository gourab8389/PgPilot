import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { Client } from 'pg';
import { expectNoA11yViolations } from './support/axe';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

const apiEnvFile = resolve(__dirname, '../../api/.env');
const localApi = existsSync(apiEnvFile) ? parseEnv(readFileSync(apiEnvFile, 'utf8')) : {};
const POOLED_PORT = Number(
  process.env.POOLER_TX_PORT ?? process.env.DB_POOLED_PORT ?? localApi.DB_POOLED_PORT ?? 6543,
);
const SESSION_PORT = Number(
  process.env.POOLER_SESSION_PORT ??
    process.env.DB_SESSION_PORT ??
    localApi.DB_SESSION_PORT ??
    15432,
);

/** Connects through the pooler over TLS (dev certificate is self-signed). */
async function poolerQuery(user: string, password: string, database: string): Promise<string> {
  const client = new Client({
    host: '127.0.0.1',
    port: POOLED_PORT,
    user,
    password,
    database,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 8000,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    const { rows } = await client.query<{ ok: number }>('SELECT 1 AS ok');
    return rows[0]?.ok === 1 ? 'OK' : 'UNEXPECTED';
  } catch (error) {
    return `ERROR ${(error as Error).message}`;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Reads user, password and database from the URI shown in the Connect tab. */
async function shownCredentials(page: Page) {
  const uri = (await page.getByLabel('URI connection', { exact: true }).innerText()).trim();
  const url = new URL(uri);
  return {
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
  };
}

test('Connect tab: reveal, copy, reset the password, rotate API keys', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({
    permissions: ['clipboard-read', 'clipboard-write'],
    baseURL: WEB_URL,
  });
  await createVerifiedUser(context, 'connect');
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  const orgSlug = new URL(page.url()).pathname.split('/').pop()!;

  // A STARTER project, created through the API; the page waits for it to become active.
  const name = `Connect ${Date.now()}`;
  const created = await context.request.post(`${API_URL}/v1/orgs/${orgSlug}/projects`, {
    data: { name, environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '17' },
    headers: { Origin: WEB_URL },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()) as { slug: string };

  await page.goto(`/dashboard/${orgSlug}/projects/${project.slug}/connect`);
  await expect(page.getByText('Connection string', { exact: true })).toBeVisible({
    timeout: 150_000,
  });

  // --- Masked by default, with plain-language explanations --------------------------------
  await expect(
    page.getByText('Best for apps, serverless and many short-lived connections.'),
  ).toBeVisible();
  await expect(page.getByLabel('URI connection', { exact: true })).toContainText('[YOUR-PASSWORD]');
  await page.getByRole('radio', { name: 'Direct' }).click();
  await expect(
    page.getByText('Best for migrations and tools that need long sessions.'),
  ).toBeVisible();
  await expect(page.getByLabel('URI connection', { exact: true })).toContainText(
    `:${SESSION_PORT}/`,
  );
  await page.getByRole('radio', { name: 'Pooled' }).click();
  await expect(page.getByLabel('URI connection', { exact: true })).toContainText(
    `:${POOLED_PORT}/`,
  );
  for (const format of [
    'psql',
    '.env',
    'Prisma',
    'Drizzle',
    'TypeORM',
    'node-postgres',
    'SQLAlchemy',
    'JDBC',
  ]) {
    await page.getByRole('tab', { name: format, exact: true }).click();
    await expect(page.getByRole('tabpanel')).toContainText('[YOUR-PASSWORD]');
  }
  await page.getByRole('tab', { name: 'URI', exact: true }).click();
  await expectNoA11yViolations(page, 'connect tab');

  // --- Reveal, copy, and the real password works ---------------------------------------------
  await page.getByRole('button', { name: 'Reveal password' }).click();
  await expect(page.getByLabel('URI connection', { exact: true })).not.toContainText(
    '[YOUR-PASSWORD]',
  );
  await expect(page.getByText(/Password visible\. It hides again after 30 seconds/)).toBeVisible();
  const first = await shownCredentials(page);
  expect(await poolerQuery(first.user, first.password, first.database)).toBe('OK');
  expect(await poolerQuery(first.user, first.password, 'postgres')).toMatch(/^ERROR/);

  await page.getByRole('button', { name: 'Copy uri connection' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(encodeURIComponent(first.password));
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(page.getByLabel('URI connection', { exact: true })).toContainText('[YOUR-PASSWORD]');

  // --- Reset the database password -------------------------------------------------------------
  await page.getByRole('button', { name: 'Reset password' }).click();
  const reset = page.getByRole('alertdialog', { name: 'Reset the database password?' });
  await expect(reset).toContainText('Every existing connection');
  await expectNoA11yViolations(page, 'reset dialog');
  const confirmButton = reset.getByRole('button', { name: 'Reset password' });
  await expect(confirmButton).toBeDisabled();
  await reset.getByLabel(`Type ${name} to confirm`).fill(name);
  await confirmButton.click();
  await expect(page.getByText('Database password reset')).toBeVisible();

  await page.getByRole('button', { name: 'Reveal password' }).click();
  await expect(page.getByLabel('URI connection', { exact: true })).not.toContainText(
    '[YOUR-PASSWORD]',
  );
  const second = await shownCredentials(page);
  expect(second.password).not.toBe(first.password);
  expect(await poolerQuery(first.user, first.password, first.database)).toMatch(/^ERROR/);
  await expect
    .poll(() => poolerQuery(second.user, second.password, second.database), { timeout: 20_000 })
    .toBe('OK');

  // --- API keys ----------------------------------------------------------------------------------
  const anon = page.getByLabel('Anon key', { exact: true });
  const service = page.getByLabel('Service role key', { exact: true });
  await expect(
    page.getByText('Never use the service_role key in browsers or mobile apps'),
  ).toBeVisible();
  const anonBefore = (await anon.innerText()).trim();
  expect(anonBefore.split('.')).toHaveLength(3);
  expect((await service.innerText()).trim()).toContain('********');

  await page.getByRole('button', { name: 'Reveal service_role key' }).click();
  await expect(page.getByRole('button', { name: 'Hide key' })).toBeVisible();
  const serviceBefore = (await service.innerText()).trim();
  expect(serviceBefore.split('.')).toHaveLength(3);
  expect(serviceBefore).not.toContain('********');
  await page.getByRole('button', { name: 'Hide key' }).click();
  await expect(service).toContainText('********');

  await page.getByRole('button', { name: 'Rotate keys' }).click();
  const rotate = page.getByRole('alertdialog', { name: 'Rotate API keys?' });
  await rotate.getByLabel(`Type ${name} to confirm`).fill(name);
  await rotate.getByRole('button', { name: 'Rotate keys' }).click();
  await expect(page.getByText(/API keys rotated/)).toBeVisible();
  await expect(anon).not.toHaveText(anonBefore);
  await page.getByRole('button', { name: 'Reveal service_role key' }).click();
  await expect(service).not.toHaveText(serviceBefore);

  await expectNoA11yViolations(page, 'connect tab with keys');

  // --- Clean up: deleting the project removes its route and database ---------------------------
  const removed = await context.request.delete(
    `${API_URL}/v1/orgs/${orgSlug}/projects/${project.slug}`,
    { data: { confirmName: name }, headers: { Origin: WEB_URL } },
  );
  expect(removed.status()).toBe(204);
  await context.close();
});
