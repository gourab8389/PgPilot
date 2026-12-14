import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { API_URL, WEB_URL, createVerifiedUser, waitForProjectActive } from './support/session';
import { waitForEmailLink } from './support/mailpit';
import { expectNoA11yViolations as auditA11y } from './support/axe';
async function expectNoA11yViolations(page: Page, label: string) {
  // Let ephemeral toast exit transitions finish before measuring text contrast.
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 12000 });
  await auditA11y(page, label);
}

const output = resolve(__dirname, '../../../screenshots/table-editor');
async function shot(page: Page, name: string) {
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: resolve(output, `${name}.png`), fullPage: true });
}
async function schema(page: Page) {
  await page.getByRole('button', { name: 'Preview SQL', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Apply schema changes', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Apply schema changes', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function newTable(page: Page, name: string) {
  await page.getByRole('button', { name: 'New table', exact: true }).click();
  await page.getByLabel('Table name', { exact: true }).fill(name);
  await schema(page);
  await expect(page.getByRole('heading', { name: `public.${name}`, exact: true })).toBeVisible();
}
async function addColumn(page: Page, name: string, type = 'text') {
  await page.getByRole('tab', { name: 'structure', exact: true }).click();
  await page.getByRole('button', { name: 'Change structure', exact: true }).click();
  await page.getByLabel('Column name', { exact: true }).fill(name);
  await page.getByLabel('Column type', { exact: true }).fill(type);
  await schema(page);
  await expect(page.getByRole('grid', { name: 'Table rows' })).toBeVisible();
}
async function edit(page: Page, row: number, col: number, text: string) {
  await page.locator(`[data-cell="${row}:${col}"]`).dblclick();
  await page.getByLabel('Value', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Stage value', exact: true }).click();
}
async function apply(page: Page) {
  await page.getByRole('button', { name: 'Review changes', exact: true }).click();
  await page.getByRole('button', { name: 'Apply all changes', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('Table Editor: grid CRUD, conflicts, structure, import/export, relationships and Viewer access', async ({
  browser,
}) => {
  test.setTimeout(600000);
  const context = await browser.newContext({
    baseURL: WEB_URL,
    viewport: { width: 1500, height: 1050 },
  });
  await createVerifiedUser(context, 'tableowner');
  const orgResponse = await context.request.post(`${API_URL}/v1/orgs`, {
    headers: { Origin: WEB_URL },
    data: { name: `Table Team ${Date.now()}` },
  });
  expect(orgResponse.ok()).toBe(true);
  const org = (await orgResponse.json()) as { slug: string };
  const created = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/projects`, {
    headers: { Origin: WEB_URL },
    data: {
      name: `Tables ${Date.now()}`,
      environment: 'DEVELOPMENT',
      tier: 'STARTER',
      postgresVersion: '17',
    },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()) as { slug: string };
  const base = `${API_URL}/v1/orgs/${org.slug}/projects/${project.slug}`;
  await waitForProjectActive(context, base);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(`/dashboard/${org.slug}/projects/${project.slug}/tables`);
  await expect(page.getByRole('heading', { name: 'Table Editor', exact: true })).toBeVisible();
  await newTable(page, 'te_categories');
  await addColumn(page, 'label');
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await edit(page, 0, 1, 'Category A');
  await apply(page);
  await newTable(page, 'te_items');
  await addColumn(page, 'title');
  await addColumn(page, 'category_id', 'bigint');
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await edit(page, 0, 1, 'First item');
  await edit(page, 0, 2, '1');
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await edit(page, 1, 1, 'Second item');
  await shot(page, 'staged-grid-light');
  await page.getByRole('button', { name: 'Review changes', exact: true }).click();
  await shot(page, 'staged-review-light');
  await expectNoA11yViolations(page, 'Table staged review');
  await page.getByRole('button', { name: 'Apply all changes', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-cell="0:1"]')).toContainText('First item');
  await shot(page, 'grid-light');
  await expectNoA11yViolations(page, 'Table grid');
  await page.locator('[data-cell="0:1"]').click();
  await page.keyboard.press('Enter');
  await page.getByLabel('Value', { exact: true }).fill('Keyboard edit');
  await page.getByRole('button', { name: 'Stage value', exact: true }).click();
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(page.locator('[data-cell="0:1"]')).toContainText('First item');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('[data-cell="0:1"]').click();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('ControlOrMeta+C');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('First item\t1');
  await page.evaluate(() => navigator.clipboard.writeText('Pasted edit\t1'));
  await page.locator('[data-cell="0:1"]').click();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(page.locator('[data-cell="0:1"]')).toContainText('Pasted edit');
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await page.locator('[data-cell="1:2"]').click();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Exact count', { exact: true })).toBeFocused();
  await page.getByRole('checkbox', { name: 'Select row 1', exact: true }).check();
  await page.getByRole('button', { name: 'Duplicate selected', exact: true }).click();
  await edit(page, 2, 1, 'Duplicated item');
  await apply(page);
  await page.getByRole('checkbox', { name: 'Select row 3', exact: true }).check();
  await page.getByRole('button', { name: 'Delete selected', exact: true }).click();
  await expect(page.locator('[data-cell="2:1"]').locator('..')).toHaveClass(/line-through/);
  await apply(page);
  await expect(page.locator('[data-cell="2:1"]')).toHaveCount(0);
  // A second authenticated browser session changes a row after the first session stages its edit.
  await edit(page, 0, 1, 'My concurrent edit');
  const second = await browser.newContext({
    baseURL: WEB_URL,
    storageState: await context.storageState(),
  });
  const snapshot = await second.request.post(`${base}/tables/rows/page`, {
    headers: { Origin: WEB_URL },
    data: { schema: 'public', table: 'te_items' },
  });
  expect(snapshot.ok()).toBe(true);
  const row = (
    (await snapshot.json()) as { rows: { key: Record<string, string>; version: string }[] }
  ).rows[0]!;
  const otherWrite = await second.request.post(`${base}/tables/rows/apply`, {
    headers: { Origin: WEB_URL },
    data: {
      schema: 'public',
      table: 'te_items',
      operations: [
        { kind: 'update', key: row.key, version: row.version, values: { title: 'Other session' } },
      ],
    },
  });
  expect(otherWrite.ok()).toBe(true);
  await page.getByRole('button', { name: 'Review changes', exact: true }).click();
  await page.getByRole('button', { name: 'Apply all changes', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Overwrite changed rows', exact: true }),
  ).toBeVisible();
  await shot(page, 'conflict');
  await page.getByRole('button', { name: 'Overwrite changed rows', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await second.close();
  await page.getByRole('button', { name: 'Open row 1', exact: true }).click();
  await shot(page, 'row-side-panel');
  await expectNoA11yViolations(page, 'Table row details');
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.getByText('Filters and sort', { exact: false }).first().click();
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  await page.getByLabel('Filter 1 column').selectOption('title');
  await page.getByLabel('Filter 1 operator').selectOption('ilike');
  await page.getByLabel('Filter 1 value').fill('%concurrent%');
  await page.getByLabel('Sort column').selectOption('title');
  await page.getByLabel('Sort direction').selectOption('desc');
  await page.getByRole('button', { name: 'Apply view', exact: true }).click();
  await expect(page.locator('[data-cell="0:1"]')).toContainText('My concurrent edit');
  await expect(page.locator('[data-cell="1:1"]')).toHaveCount(0);
  await page.getByLabel('View name').fill('Concurrent items');
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  await expect(page.getByLabel('Saved view').locator('option')).toContainText([
    'Load saved view',
    'Concurrent items',
  ]);
  await page.getByText('Filters and sort', { exact: false }).first().click();
  await page.getByRole('button', { name: 'Clear view', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByLabel('Import file').setInputFiles({
    name: 'bad.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,category_id\r\nBad row,not-a-number\r\n'),
  });
  await page.getByRole('button', { name: 'Validate import', exact: true }).click();
  await expect(page.getByText(/Validation failed:/)).toBeVisible();
  await shot(page, 'import-errors');
  await expectNoA11yViolations(page, 'Table import errors');
  await page.getByLabel('Import file').setInputFiles({
    name: 'good.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,category_id\r\nImported row,1\r\n'),
  });
  await page.getByRole('button', { name: 'Validate import', exact: true }).click();
  await expect(page.getByText(/Validation passed for 1 rows/)).toBeVisible();
  await page.getByRole('button', { name: 'Import validated file', exact: true }).click();
  await expect(page.getByText('Imported 1 rows.', { exact: true })).toBeVisible();
  await page.getByLabel('Import file').setInputFiles({
    name: 'identity-upsert.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('id,title,category_id\r\n1,Identity upsert,1\r\n'),
  });
  await page.getByLabel('Import conflict strategy').selectOption('upsert');
  await expect(page.getByLabel('Map id')).toHaveValue('id');
  await page.getByRole('button', { name: 'Validate import', exact: true }).click();
  await expect(page.getByText(/Validation passed for 1 rows/)).toBeVisible();
  await page.getByRole('button', { name: 'Import validated file', exact: true }).click();
  await expect(page.getByText('Imported 1 rows.', { exact: true })).toBeVisible();

  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.getByRole('tab', { name: 'structure', exact: true }).click();
  await page.getByRole('button', { name: 'Change structure', exact: true }).click();
  await page.getByLabel('Schema operation').selectOption('createIndex');
  await page.getByLabel('New name', { exact: true }).fill('te_items_title_idx');
  await page.getByRole('checkbox', { name: 'title', exact: true }).check();
  await schema(page);
  await page.getByRole('tab', { name: 'structure', exact: true }).click();
  await page.getByRole('button', { name: 'Change structure', exact: true }).click();
  await page.getByLabel('Schema operation').selectOption('addForeignKey');
  await page.getByLabel('New name', { exact: true }).fill('te_items_category_fk');
  await page.getByRole('checkbox', { name: 'category_id', exact: true }).check();
  await page.getByLabel('Referenced table').selectOption('public.te_categories');
  await page
    .getByRole('group', { name: 'Referenced columns (matching order)', exact: true })
    .getByRole('checkbox', { name: 'id', exact: true })
    .check();
  await schema(page);
  await page.getByRole('tab', { name: 'structure', exact: true }).click();
  await shot(page, 'structure');
  await expectNoA11yViolations(page, 'Table structure');
  await page.getByRole('tab', { name: 'relationships', exact: true }).click();
  await expect(
    page.getByRole('group', { name: 'Tables and foreign-key relationships' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await shot(page, 'er-diagram');
  await expectNoA11yViolations(page, 'Table ER diagram');
  await page
    .getByRole('group', { name: 'Tables and foreign-key relationships' })
    .getByRole('button', { name: /^public\.te_items/ })
    .click();
  await page.getByRole('tab', { name: 'rows', exact: true }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download export', exact: true }).click();
  expect((await exported).suggestedFilename()).toBe('te_items.csv');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('tab', { name: 'history', exact: true }).click();
  await expect(page.getByText(/addForeignKey public.te_items/)).toBeVisible();
  const migration = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export migration.sql', exact: true }).click();
  expect((await migration).suggestedFilename()).toBe('migration.sql');
  await page.getByRole('tab', { name: 'rows', exact: true }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'grid-dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'mobile-dark');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'View row', exact: true }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectNoA11yViolations(page, 'Table mobile row');
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.emulateMedia({ colorScheme: 'light' });
  await shot(page, 'mobile-light');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const viewerContext = await browser.newContext({ baseURL: WEB_URL });
  const viewer = await createVerifiedUser(viewerContext, 'tableviewer');
  const invite = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/invitations`, {
    headers: { Origin: WEB_URL },
    data: { email: viewer.email, role: 'VIEWER' },
  });
  expect(invite.ok()).toBe(true);
  const token = new URL(await waitForEmailLink(viewer.email, '/accept-invite')).searchParams.get(
    'token',
  );
  expect(
    (
      await viewerContext.request.post(`${API_URL}/v1/invitations/accept`, {
        headers: { Origin: WEB_URL },
        data: { token },
      })
    ).ok(),
  ).toBe(true);
  const viewerPage = await viewerContext.newPage();
  await viewerPage.goto(`/dashboard/${org.slug}/projects/${project.slug}/tables`);
  await expect(viewerPage.getByRole('grid', { name: 'Table rows' })).toBeVisible();
  await expect(viewerPage.getByRole('button', { name: 'New table', exact: true })).toHaveCount(0);
  await expect(viewerPage.getByRole('button', { name: 'Add row', exact: true })).toHaveCount(0);
  await expectNoA11yViolations(viewerPage, 'Table Viewer');
  await viewerContext.close();
  await context.close();
});
