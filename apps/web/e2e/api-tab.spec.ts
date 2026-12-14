import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from './support/axe';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

const requireGateway = createRequire(resolve(__dirname, '../../gateway/package.json'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { WebSocket } = requireGateway('ws') as any;
const GATEWAY = process.env.GATEWAY_TEST_URL ?? 'http://127.0.0.1:4200';

test('API tab: enable the Data API, grant anon with RLS, call it with the anon key, realtime within a second, disable', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const run = Date.now();
  const context = await browser.newContext({ baseURL: WEB_URL });
  await createVerifiedUser(context, 'apiowner');
  const org = (await (
    await context.request.post(`${API_URL}/v1/orgs`, { data: { name: `Api Team ${run}` }, headers: { Origin: WEB_URL } })
  ).json()) as { slug: string };
  const created = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/projects`, {
    data: { name: `Api ${run}`, environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '17' },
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

  // A table created through the query editor's endpoint.
  const sql = (text: string) =>
    context.request.post(`${base}/query`, {
      data: { sql: text, mode: 'write', confirmed: true },
      headers: { Origin: WEB_URL },
    });
  await sql(
    "CREATE TABLE notes (id serial PRIMARY KEY, body text NOT NULL, is_public boolean NOT NULL DEFAULT false); INSERT INTO notes (body, is_public) VALUES ('shown', true), ('hidden', false)",
  );

  const page = await context.newPage();
  await page.goto(`/dashboard/${org.slug}/projects/${project.slug}/api`);
  await expectNoA11yViolations(page, 'API tab, Data API off');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText('Running').first()).toBeVisible({ timeout: 90_000 });
  await expect(page.getByLabel('Project URL', { exact: true })).toContainText(`https://${project.ref}.pg-pilot.example.com`);
  await expectNoA11yViolations(page, 'API tab, Data API on');

  // Tables and access: grant anon select first (warning, no RLS), then RLS and a policy.
  await page.getByRole('tab', { name: 'Tables and access' }).click();
  await page.getByRole('checkbox', { name: 'anon select on notes' }).click();
  await expect(page.getByRole('checkbox', { name: 'anon select on notes' })).toBeChecked();
  await expect(page.getByText('Anyone with your anon key can read this table')).toBeVisible();
  await expectNoA11yViolations(page, 'tables with an exposure warning');
  await page.getByRole('button', { name: 'Enable RLS' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Enable RLS' }).click();
  await expect(page.getByText(/RLS on/)).toBeVisible();
  await expect(page.getByText('Anyone with your anon key can read this table')).toHaveCount(0);
  await sql('CREATE POLICY pub ON notes FOR SELECT USING (is_public)');

  // The anon key reads only the allowed row, through the gateway.
  const keys = (await (await context.request.get(`${base}/api-keys`)).json()) as { anonKey: string };
  await expect
    .poll(
      async () => {
        const res = await fetch(`${GATEWAY}/p/${project.ref}/rest/v1/notes?select=body`, {
          headers: { apikey: keys.anonKey, authorization: `Bearer ${keys.anonKey}` },
        });
        return res.status === 200 ? ((await res.json()) as { body: string }[]).map((r) => r.body) : res.status;
      },
      { timeout: 20_000, intervals: [500] },
    )
    .toEqual(['shown']);

  // Explorer: the same call from the UI.
  await page.getByRole('tab', { name: 'API explorer' }).click();
  await page.getByLabel('Table', { exact: true }).fill('notes');
  await expect(page.getByLabel('curl command')).toContainText('/rest/v1/notes?select=*');
  await expectNoA11yViolations(page, 'API explorer');

  // Realtime: turn on, publish notes, and see an insert arrive within a second.
  await page.getByRole('tab', { name: 'Realtime' }).click();
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText('Tables that publish changes')).toBeVisible();
  await page.getByRole('checkbox', { name: 'public.notes' }).click();
  await expect(page.getByText('1 of 5').first()).toBeVisible({ timeout: 15_000 });
  await expectNoA11yViolations(page, 'Realtime section');

  const ws = new WebSocket(`ws://127.0.0.1:4200/p/${project.ref}/realtime/v1/websocket?apikey=${keys.anonKey}`);
  const events: { new?: { body?: string } }[] = [];
  ws.on('message', (data: Buffer) => {
    const message = JSON.parse(data.toString()) as { type: string; new?: { body?: string } };
    if (message.type === 'event') events.push(message);
  });
  await new Promise((done) => ws.on('open', done));
  await new Promise((done) => setTimeout(done, 300));
  ws.send(JSON.stringify({ type: 'subscribe', id: 'n', table: 'public.notes' }));
  await new Promise((done) => setTimeout(done, 1000));
  const started = Date.now();
  await sql("INSERT INTO notes (body, is_public) VALUES ('live row', true)");
  await expect.poll(() => events.some((e) => e.new?.body === 'live row'), { timeout: 5000, intervals: [50] }).toBe(true);
  expect(Date.now() - started).toBeLessThan(1500);
  ws.close();

  // Disable both.
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Turn on' })).toBeVisible();
  await page.getByRole('tab', { name: 'Data API' }).click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Turn on' })).toBeVisible();
  const off = await fetch(`${GATEWAY}/p/${project.ref}/rest/v1/notes`, { headers: { apikey: keys.anonKey } });
  expect(off.status).toBe(404);
  await context.close();
});
