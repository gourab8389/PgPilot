import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContextOptions } from '@playwright/test';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

/** API tab screenshots, written to <repo>/screenshots (gitignored). */
const OUT_DIR = resolve(__dirname, '..', '..', '..', 'screenshots');
let state: BrowserContextOptions['storageState'];
let path = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(420_000);
  mkdirSync(OUT_DIR, { recursive: true });
  const context = await browser.newContext();
  await createVerifiedUser(context, 'apishots');
  const org = (await (
    await context.request.post(`${API_URL}/v1/orgs`, { data: { name: `Api Shots ${Date.now()}` }, headers: { Origin: WEB_URL } })
  ).json()) as { slug: string };
  const created = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/projects`, {
    data: { name: 'Shop DB', environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '17' },
    headers: { Origin: WEB_URL },
  });
  const project = (await created.json()) as { slug: string; ref: string };
  const base = `${API_URL}/v1/orgs/${org.slug}/projects/${project.slug}`;
  await expect
    .poll(async () => ((await (await context.request.get(base)).json()) as { status: string }).status, {
      timeout: 240_000,
      intervals: [2000],
    })
    .toBe('ACTIVE');
  const json = { Origin: WEB_URL };
  const sql = (text: string) =>
    context.request.post(`${base}/query`, { data: { sql: text, mode: 'write', confirmed: true }, headers: json });
  await sql(
    `CREATE TABLE products (id serial PRIMARY KEY, name text, price numeric);
     CREATE TABLE orders (id serial PRIMARY KEY, customer text, total numeric);
     CREATE TABLE reviews (id serial PRIMARY KEY, body text);
     ALTER TABLE products ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON products FOR SELECT USING (true);
     INSERT INTO products (name, price) VALUES ('Mug', 9.5), ('Poster', 14)`,
  );
  await context.request.put(`${base}/data-api/enable`, { headers: json });
  // The explorer calls the gateway from the dashboard's own origin.
  await context.request.patch(`${base}/data-api`, { data: { corsOrigins: [WEB_URL] }, headers: json });
  await context.request.put(`${base}/data-api/tables/public/products/grants`, { data: { role: 'anon', operations: ['select'] }, headers: json });
  // Granted without row security: the warning shows.
  await context.request.put(`${base}/data-api/tables/public/reviews/grants`, { data: { role: 'anon', operations: ['select', 'insert'] }, headers: json });
  await context.request.put(`${base}/realtime/enable`, { headers: json });
  await context.request.put(`${base}/realtime/tables`, { data: { tables: ['public.products'] }, headers: json });
  path = `/dashboard/${org.slug}/projects/${project.slug}/api`;
  state = await context.storageState();
  await context.close();
});

for (const [mode, accent] of [
  ['light', 'violet'],
  ['dark', 'emerald'],
] as const) {
  test(`api screenshots (${mode})`, async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ colorScheme: mode, viewport: { width: 1440, height: 900 }, storageState: state });
    await context.addCookies([{ name: 'spx_accent', value: accent, url: WEB_URL }]);
    const page = await context.newPage();
    const shot = (name: string) => page.screenshot({ path: join(OUT_DIR, `api-${name}-${mode}.png`), fullPage: true });
    await page.goto(path);
    await expect(page.getByLabel('Project URL', { exact: true })).toBeVisible({ timeout: 30_000 });
    await shot('data-api');
    await page.getByRole('tab', { name: 'Tables and access' }).click();
    await expect(page.getByText('Anyone with your anon key can read this table')).toBeVisible({ timeout: 20_000 });
    await shot('tables');
    await page.getByRole('tab', { name: 'Realtime' }).click();
    await expect(page.getByText('Tables that publish changes')).toBeVisible();
    await shot('realtime');
    await page.getByRole('tab', { name: 'API explorer' }).click();
    await page.getByLabel('Table', { exact: true }).fill('products');
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByLabel('Response')).toContainText('Mug', { timeout: 20_000 });
    await shot('explorer');
    await context.close();
  });
}

test('api screenshots (mobile)', async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 390, height: 844 }, storageState: state });
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.getByLabel('Project URL', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: join(OUT_DIR, 'api-data-api-mobile-dark.png'), fullPage: true });
  await page.getByRole('tab', { name: 'Tables and access' }).click();
  await expect(page.getByText('Anyone with your anon key can read this table')).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: join(OUT_DIR, 'api-tables-mobile-dark.png'), fullPage: true });
  await context.close();
});
