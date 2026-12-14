import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContextOptions } from '@playwright/test';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

/** Backups tab screenshots, written to <repo>/screenshots (gitignored). */
const OUT_DIR = resolve(__dirname, '..', '..', '..', 'screenshots');
let state: BrowserContextOptions['storageState'];
let path = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(420_000);
  mkdirSync(OUT_DIR, { recursive: true });
  const context = await browser.newContext();
  await createVerifiedUser(context, 'bshots');
  const org = (await (
    await context.request.post(`${API_URL}/v1/orgs`, {
      data: { name: `Shots ${Date.now()}` },
      headers: { Origin: WEB_URL },
    })
  ).json()) as { slug: string };
  const created = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/projects`, {
    data: { name: 'Shots DB', environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '17' },
    headers: { Origin: WEB_URL },
  });
  const project = (await created.json()) as { slug: string; ref: string };
  const base = `${API_URL}/v1/orgs/${org.slug}/projects`;
  await expect
    .poll(
      async () =>
        (
          (await (await context.request.get(`${base}/${project.slug}`)).json()) as {
            status: string;
          }
        ).status,
      { timeout: 240_000, intervals: [2000] },
    )
    .toBe('ACTIVE');
  await context.request.post(`${base}/${project.ref}/query`, {
    data: {
      sql: 'CREATE TABLE customers AS SELECT g AS id, md5(g::text) AS email FROM generate_series(1, 5000) g',
      mode: 'write',
      confirmed: true,
    },
    headers: { Origin: WEB_URL },
  });
  for (const body of [
    { type: 'FULL', format: 'CUSTOM' },
    { type: 'SCHEMA_ONLY', format: 'SQL' },
  ]) {
    await context.request.post(`${base}/${project.ref}/backups`, {
      data: body,
      headers: { Origin: WEB_URL },
    });
  }
  await context.request.post(`${base}/${project.ref}/exports`, {
    data: { kind: 'CSV_ZIP', tables: ['public.customers'] },
    headers: { Origin: WEB_URL },
  });
  await context.request.put(`${base}/${project.ref}/backup-schedule`, {
    data: { enabled: true, preset: 'DAILY', hourUtc: 3, retentionDays: 14 },
    headers: { Origin: WEB_URL },
  });
  path = `/dashboard/${org.slug}/projects/${project.slug}/backups`;
  state = await context.storageState();
  await context.close();
});

for (const [mode, accent] of [
  ['light', 'violet'],
  ['dark', 'emerald'],
] as const) {
  test(`backups screenshots (${mode})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({
      colorScheme: mode,
      viewport: { width: 1440, height: 900 },
      storageState: state,
    });
    await context.addCookies([{ name: 'spx_accent', value: accent, url: WEB_URL }]);
    const page = await context.newPage();
    const shot = (name: string, full = true) =>
      page.screenshot({ path: join(OUT_DIR, `backups-${name}-${mode}.png`), fullPage: full });
    await page.goto(path);
    const table = page.getByRole('table', { name: 'Backups' });
    await expect(table.getByText('Completed').first()).toBeVisible({ timeout: 180_000 });
    await expect(page.getByRole('table', { name: 'Exports' }).getByText('Completed')).toBeVisible({
      timeout: 120_000,
    });
    await shot('tab');
    await page.getByRole('button', { name: 'Create backup' }).click();
    await page
      .getByRole('dialog', { name: 'Create a backup' })
      .screenshot({ path: join(OUT_DIR, `backups-create-dialog-${mode}.png`) });
    await page.keyboard.press('Escape');
    await page.getByText('Export data').scrollIntoViewIfNeeded();
    await page
      .locator('section, div')
      .filter({ hasText: 'Export data' })
      .last()
      .screenshot({ path: join(OUT_DIR, `backups-export-${mode}.png`) })
      .catch(() => undefined);
    await page.getByText('Automatic backups').first().scrollIntoViewIfNeeded();
    await page
      .locator('section, div')
      .filter({ hasText: 'Automatic backups' })
      .last()
      .screenshot({ path: join(OUT_DIR, `backups-schedule-${mode}.png`) })
      .catch(() => undefined);
    await page
      .getByRole('button', { name: /^Restore backup/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog', { name: 'Restore to a new project' });
    await dialog.getByLabel('New project name').fill(`Restored ${mode} ${Date.now()}`);
    await dialog.screenshot({ path: join(OUT_DIR, `backups-restore-dialog-${mode}.png`) });
    await dialog.getByRole('button', { name: 'Restore to new project' }).click();
    await expect(page.getByRole('dialog', { name: 'Restoring your backup' })).toBeVisible();
    await page
      .getByRole('dialog')
      .screenshot({ path: join(OUT_DIR, `backups-restore-progress-${mode}.png`) });
    await expect(page.getByRole('link', { name: 'Open the new project' })).toBeVisible({
      timeout: 300_000,
    });
    await context.close();
  });
}

test('backups screenshots (mobile)', async ({ browser }) => {
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    storageState: state,
  });
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.getByRole('table', { name: 'Backups' })).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: join(OUT_DIR, 'backups-mobile-dark.png'), fullPage: true });
  await context.close();
});
