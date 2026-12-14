import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContextOptions, type Page } from '@playwright/test';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

/** Query editor screenshots, written to <repo>/screenshots (gitignored). */
const OUT_DIR = resolve(__dirname, '..', '..', '..', 'screenshots');
let state: BrowserContextOptions['storageState'];
let editorPath = '';

async function setSql(page: Page, sql: string) {
  await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 60_000 });
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          monaco: { editor: { getEditors(): Array<{ setValue(v: string): void }> } };
        }
      ).monaco.editor
        .getEditors()[0]!
        .setValue(value),
    sql,
  );
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  mkdirSync(OUT_DIR, { recursive: true });
  const context = await browser.newContext();
  await createVerifiedUser(context, 'qshots');
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  const orgSlug = new URL(page.url()).pathname.split('/').pop()!;
  const created = await context.request.post(`${API_URL}/v1/orgs/${orgSlug}/projects`, {
    data: {
      name: `Shots ${Date.now()}`,
      environment: 'DEVELOPMENT',
      tier: 'STARTER',
      postgresVersion: '17',
    },
    headers: { Origin: WEB_URL },
  });
  const project = (await created.json()) as { slug: string };
  editorPath = `/dashboard/${orgSlug}/projects/${project.slug}/query`;
  state = await context.storageState();
  await page.goto(editorPath);
  await expect(page.getByRole('toolbar', { name: 'Query' })).toBeVisible({ timeout: 240_000 });
  // Seed some data once.
  await page.getByRole('combobox', { name: 'Mode' }).click();
  await page.getByRole('option', { name: 'Read-write' }).click();
  await setSql(
    page,
    `CREATE TABLE customers (id serial PRIMARY KEY, email text NOT NULL UNIQUE, plan text DEFAULT 'free', profile jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE orders (id bigserial PRIMARY KEY, customer_id int REFERENCES customers(id), total numeric(10,2), note text);
CREATE INDEX orders_customer_idx ON orders (customer_id);
INSERT INTO customers (email, plan, profile) SELECT 'user' || g || '@example.com', (ARRAY['free','pro','team'])[1 + g % 3], jsonb_build_object('seats', g, 'tags', jsonb_build_array('a','b')) FROM generate_series(1, 60) g;
INSERT INTO orders (customer_id, total, note) SELECT 1 + g % 60, round((random() * 500)::numeric, 2), CASE WHEN g % 7 = 0 THEN NULL ELSE 'order ' || g END FROM generate_series(1, 200) g`,
  );
  await page.getByRole('toolbar', { name: 'Query' }).getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('tab', { name: /Messages/ })).toBeVisible({ timeout: 30_000 });
  await context.close();
});

for (const [mode, accent] of [
  ['light', 'violet'],
  ['dark', 'emerald'],
] as const) {
  test(`query editor screenshots (${mode}, ${accent})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({
      colorScheme: mode,
      viewport: { width: 1440, height: 900 },
      storageState: state,
    });
    await context.addCookies([{ name: 'spx_accent', value: accent, url: WEB_URL }]);
    const page = await context.newPage();
    const shot = (name: string, fullPage = false) =>
      page.screenshot({ path: join(OUT_DIR, `query-${name}-${mode}-${accent}.png`), fullPage });
    const toolbar = page.getByRole('toolbar', { name: 'Query' });

    await page.goto(editorPath);
    await expect(toolbar).toBeVisible({ timeout: 60_000 });

    // Editor with results
    await setSql(
      page,
      'SELECT c.id, c.email, c.plan, c.profile, count(o.id) AS orders, sum(o.total) AS revenue\nFROM customers c LEFT JOIN orders o ON o.customer_id = c.id\nGROUP BY c.id ORDER BY revenue DESC',
    );
    await toolbar.getByRole('button', { name: 'Run' }).click();
    await expect(
      page.getByRole('grid', { name: 'Result' }).getByRole('gridcell').first(),
    ).toBeVisible();
    await shot('editor-results');

    // Schema browser with a table expanded
    const schema = page.getByRole('region', { name: 'Schema browser' });
    await schema.getByRole('button', { name: 'Show columns of customers' }).click();
    await shot('schema-browser');

    // Table viewer
    await schema.getByRole('button', { name: 'Open public.orders' }).click();
    await expect(page.getByRole('grid', { name: 'Rows of public.orders' })).toBeVisible();
    await shot('table-viewer');

    // Error state
    await page
      .getByRole('group', { name: 'Editor tabs' })
      .getByRole('button', { name: /^Query/ })
      .first()
      .click();
    await setSql(page, "SELECT id, emial\nFROM customers\nWHERE plan = 'pro'");
    await toolbar.getByRole('button', { name: 'Run' }).click();
    await expect(page.getByText(/column "emial" does not exist/).first()).toBeVisible();
    await expect(page.locator('.squiggly-error').first()).toBeVisible();
    await shot('error');

    // Dangerous statement dialog
    await page.getByRole('combobox', { name: 'Mode' }).click();
    await page.getByRole('option', { name: 'Read-write' }).click();
    await setSql(page, 'DELETE FROM orders');
    await toolbar.getByRole('button', { name: 'Run' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Run this statement?' })).toBeVisible();
    await shot('dangerous-dialog');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await context.close();
  });
}

test('query editor screenshots (mobile)', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    storageState: state,
  });
  const page = await context.newPage();
  await page.goto(editorPath);
  await expect(page.getByRole('toolbar', { name: 'Query' })).toBeVisible({ timeout: 60_000 });
  await setSql(page, 'SELECT id, email, plan FROM customers ORDER BY id LIMIT 20');
  await page.getByRole('toolbar', { name: 'Query' }).getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('grid', { name: 'Result' })).toBeVisible();
  await page.screenshot({ path: join(OUT_DIR, 'query-mobile-dark-violet.png'), fullPage: true });
  await context.close();
});
