import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContextOptions } from '@playwright/test';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

/** Connect tab screenshots, written to <repo>/screenshots (gitignored). */
const OUT_DIR = resolve(__dirname, '..', '..', '..', 'screenshots');
let state: BrowserContextOptions['storageState'];
let connectPath = '';
let projectName = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(OUT_DIR, { recursive: true });
  const context = await browser.newContext();
  await createVerifiedUser(context, 'shots');
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  const orgSlug = new URL(page.url()).pathname.split('/').pop()!;
  projectName = `Shots ${Date.now()}`;
  const created = await context.request.post(`${API_URL}/v1/orgs/${orgSlug}/projects`, {
    data: { name: projectName, environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '17' },
    headers: { Origin: WEB_URL },
  });
  const project = (await created.json()) as { slug: string };
  connectPath = `/dashboard/${orgSlug}/projects/${project.slug}/connect`;
  state = await context.storageState();
  await context.close();
});

for (const mode of ['light', 'dark'] as const) {
  test(`connect tab screenshots (${mode})`, async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({
      colorScheme: mode,
      viewport: { width: 1440, height: 900 },
      storageState: state,
    });
    const page = await context.newPage();
    const shot = (name: string) =>
      page.screenshot({ path: join(OUT_DIR, `connect-${name}-${mode}.png`), fullPage: true });

    await page.goto(connectPath);
    await expect(page.getByText('Connection string', { exact: true })).toBeVisible({
      timeout: 150_000,
    });
    await shot('pooled-masked');

    await page.getByRole('radio', { name: 'Direct' }).click();
    await expect(page.getByLabel('URI connection', { exact: true })).toContainText(`:${Number(process.env.POOLER_SESSION_PORT ?? 15432)}/`);
    await shot('direct-masked');

    await page.getByRole('radio', { name: 'Pooled' }).click();
    await page.getByRole('button', { name: 'Reveal password' }).click();
    await expect(page.getByLabel('URI connection', { exact: true })).not.toContainText(
      '[YOUR-PASSWORD]',
    );
    await shot('pooled-revealed');

    await page.getByRole('radio', { name: 'Direct' }).click();
    await shot('direct-revealed');

    await page.getByRole('button', { name: 'Reveal service_role key' }).click();
    await expect(page.getByRole('button', { name: 'Hide key' })).toBeVisible();
    await page.getByText('API keys', { exact: true }).scrollIntoViewIfNeeded();
    await shot('api-keys');

    await page.getByRole('button', { name: 'Reset password' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Reset the database password?' });
    await dialog.getByLabel(`Type ${projectName} to confirm`).fill(projectName);
    await dialog.screenshot({ path: join(OUT_DIR, `connect-reset-dialog-${mode}.png`) });
    await context.close();
  });
}
