import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './support/axe';
import { waitForEmailLink } from './support/mailpit';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

declare global {
  interface Window {
    monaco?: {
      editor: {
        getEditors(): Array<{ setValue(value: string): void; getValue(): string }>;
        getModelMarkers(filter: object): unknown[];
      };
    };
  }
}

/** Replaces the editor text (typing into Monaco would fight its autocomplete and auto-closing). */
async function setSql(page: Page, sql: string) {
  await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 60_000 });
  await page.evaluate((value) => window.monaco!.editor.getEditors()[0]!.setValue(value), sql);
}

const editorText = (page: Page) =>
  page.evaluate(() => window.monaco!.editor.getEditors()[0]!.getValue());

async function setMode(page: Page, mode: 'Read-only' | 'Read-write') {
  await page.getByRole('combobox', { name: 'Mode' }).click();
  await page.getByRole('option', { name: mode }).click();
}

test('query editor: run, write, browse, errors, cancel, save, history and viewer limits', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const run = Date.now();

  // --- A team org with a project, an owner and a viewer -------------------------------------
  const ownerContext = await browser.newContext({ baseURL: WEB_URL });
  await createVerifiedUser(ownerContext, 'qowner');
  const orgName = `Query Team ${run}`;
  const org = await ownerContext.request.post(`${API_URL}/v1/orgs`, {
    data: { name: orgName },
    headers: { Origin: WEB_URL },
  });
  expect(org.ok()).toBe(true);
  const orgSlug = ((await org.json()) as { slug: string }).slug;
  const project = await ownerContext.request.post(`${API_URL}/v1/orgs/${orgSlug}/projects`, {
    data: {
      name: `Editor ${run}`,
      environment: 'DEVELOPMENT',
      tier: 'STARTER',
      postgresVersion: '17',
    },
    headers: { Origin: WEB_URL },
  });
  expect(project.status()).toBe(201);
  const projectSlug = ((await project.json()) as { slug: string }).slug;
  const editorPath = `/dashboard/${orgSlug}/projects/${projectSlug}/query`;

  const viewerContext = await browser.newContext({ baseURL: WEB_URL });
  const viewer = await createVerifiedUser(viewerContext, 'qviewer');
  const invite = await ownerContext.request.post(`${API_URL}/v1/orgs/${orgSlug}/invitations`, {
    data: { email: viewer.email, role: 'VIEWER' },
    headers: { Origin: WEB_URL },
  });
  expect(invite.ok()).toBe(true);
  const token = new URL(await waitForEmailLink(viewer.email, '/accept-invite')).searchParams.get(
    'token',
  );
  const accepted = await viewerContext.request.post(`${API_URL}/v1/invitations/accept`, {
    data: { token },
    headers: { Origin: WEB_URL },
  });
  expect(accepted.ok()).toBe(true);

  // --- Open the editor once the project is active ------------------------------------------
  const page = await ownerContext.newPage();
  await page.goto(editorPath);
  const toolbar = page.getByRole('toolbar', { name: 'Query' });
  await expect(toolbar).toBeVisible({ timeout: 240_000 });

  // SELECT 1
  await setSql(page, 'SELECT 1 AS one');
  await toolbar.getByRole('button', { name: 'Run' }).click();
  const grid = page.getByRole('grid', { name: 'Result' });
  await expect(grid.getByRole('gridcell').first()).toHaveText('1');
  await expect(grid.getByRole('columnheader', { name: /one/ })).toContainText('integer');

  // Read-only mode is enforced by Postgres, not by the page.
  await setSql(page, 'CREATE TABLE pw_blocked (id int)');
  await toolbar.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByText(/read-only transaction/i).first()).toBeVisible();

  // --- Create a table in read-write mode and see it in the schema browser --------------------
  await setMode(page, 'Read-write');
  await setSql(
    page,
    "CREATE TABLE pw_items (id serial PRIMARY KEY, name text, doc jsonb); INSERT INTO pw_items (name, doc) VALUES ('alpha', '{\"a\":1}'), ('beta', NULL)",
  );
  await toolbar.getByRole('button', { name: 'Run' }).click();
  await page.getByRole('tab', { name: /Messages/ }).click();
  await expect(page.getByText(/committed/)).toBeVisible();
  const schemaBrowser = page.getByRole('region', { name: 'Schema browser' });
  await expect(schemaBrowser.getByText('pw_items')).toBeVisible({ timeout: 20_000 });

  // --- Table viewer: data, columns, indexes --------------------------------------------------
  await schemaBrowser.getByRole('button', { name: 'Open public.pw_items' }).click();
  await expect(
    page
      .getByRole('group', { name: 'Editor tabs' })
      .getByRole('button', { name: 'public.pw_items', exact: true }),
  ).toHaveAttribute('aria-current', 'true');
  const rows = page.getByRole('grid', { name: 'Rows of public.pw_items' });
  await expect(rows.getByRole('gridcell', { name: 'alpha' })).toBeVisible();
  await expect(rows.getByRole('gridcell', { name: 'id: NULL' })).toHaveCount(0);
  await expect(rows.getByLabel('doc: NULL')).toBeVisible(); // NULL shown distinctly
  await page.getByRole('tab', { name: 'Columns' }).click();
  await expect(page.getByRole('cell', { name: 'jsonb' })).toBeVisible();
  await page.getByRole('tab', { name: 'Indexes' }).click();
  await expect(page.getByText('pw_items_pkey').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Data' }).click();
  await rows.getByRole('button', { name: 'Expand doc' }).click();
  const jsonDialog = page.getByRole('dialog', { name: 'doc' });
  await expect(jsonDialog.getByLabel('Value')).toContainText('"a": 1');
  await page.keyboard.press('Escape');

  // "Select 100 rows" from the table menu opens a query tab and runs it.
  await schemaBrowser.getByRole('button', { name: 'Actions for pw_items' }).click();
  await page.getByRole('menuitem', { name: 'Select 100 rows' }).click();
  await expect(
    page.getByRole('grid', { name: 'Result' }).getByRole('gridcell', { name: 'beta' }),
  ).toBeVisible();

  // --- A failing query shows the error with its position -------------------------------------
  await setSql(page, 'SELECT * FROM missing_table');
  await toolbar.getByRole('button', { name: 'Run' }).click();
  await expect(
    page.getByText('relation "missing_table" does not exist', { exact: true }),
  ).toBeVisible();
  const goTo = page.getByRole('button', { name: /Line 1, column 15/ });
  await expect(goTo).toBeVisible();
  await expect(page.locator('.squiggly-error').first()).toBeVisible();
  await goTo.click();

  // --- pg_sleep and cancel ---------------------------------------------------------------------
  await setSql(page, 'SELECT pg_sleep(30)');
  await toolbar.getByRole('button', { name: 'Run' }).click();
  await expect(toolbar.getByText(/Running/)).toBeVisible();
  await toolbar.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Query cancelled')).toBeVisible({ timeout: 20_000 });
  await expect(toolbar.getByRole('button', { name: 'Run' })).toBeVisible();

  // --- Dangerous statements ask first ---------------------------------------------------------
  await setSql(page, 'DELETE FROM pw_items');
  await toolbar.getByRole('button', { name: 'Run' }).click();
  const danger = page.getByRole('alertdialog', { name: 'Run this statement?' });
  await expect(danger).toBeVisible();
  await danger.getByRole('button', { name: 'Cancel' }).click();
  await setSql(page, 'SELECT count(*) AS n FROM pw_items');
  await toolbar.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('grid', { name: 'Result' }).getByRole('gridcell').first()).toHaveText(
    '2',
  ); // declining deleted nothing

  // --- Save a query, then reload it from history -------------------------------------------------
  await setSql(page, 'SELECT name FROM pw_items ORDER BY id');
  await toolbar.getByRole('button', { name: 'Save' }).click();
  const saveDialog = page.getByRole('dialog', { name: 'Save query' });
  await saveDialog.getByLabel('Name').fill('Item names');
  await saveDialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Query saved')).toBeVisible();
  await page.getByRole('tab', { name: /^Saved/ }).click();
  await expect(
    page.getByRole('list', { name: 'Saved queries' }).getByText('Item names'),
  ).toBeVisible();

  await setSql(page, 'SELECT 42 AS answer');
  await toolbar.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('grid', { name: 'Result' }).getByRole('gridcell').first()).toHaveText(
    '42',
  );
  await setSql(page, 'SELECT 1');
  await page.getByRole('tab', { name: /^History/ }).click();
  await page
    .getByRole('list', { name: 'Query history' })
    .getByRole('button', { name: /SELECT 42 AS answer/ })
    .click();
  await expect.poll(() => editorText(page)).toBe('SELECT 42 AS answer');

  // Export is client side from the loaded rows.
  const csv = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  expect((await csv).suggestedFilename()).toBe('results-1.csv');

  // --- Shortcuts help and accessibility ------------------------------------------------------------
  await toolbar.getByRole('button', { name: 'Keyboard shortcuts' }).click();
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText(
    'Ctrl/⌘ + Enter',
  );
  await page.keyboard.press('Escape');
  await expectNoA11yViolations(page, 'query editor');

  // --- A viewer can read but never switch to write mode ---------------------------------------------
  const viewerPage = await viewerContext.newPage();
  await viewerPage.goto(editorPath);
  const viewerToolbar = viewerPage.getByRole('toolbar', { name: 'Query' });
  await expect(viewerToolbar).toBeVisible({ timeout: 60_000 });
  await expect(viewerToolbar.getByRole('combobox', { name: 'Mode' })).toBeDisabled();
  await expect(viewerToolbar.getByRole('button', { name: 'Save' })).toBeDisabled();
  await setSql(viewerPage, 'SELECT count(*) AS n FROM pw_items');
  await viewerToolbar.getByRole('button', { name: 'Run' }).click();
  await expect(
    viewerPage.getByRole('grid', { name: 'Result' }).getByRole('gridcell').first(),
  ).toHaveText('2');
  const forged = await viewerContext.request.post(
    `${API_URL}/v1/orgs/${orgSlug}/projects/${projectSlug}/query`,
    {
      data: { sql: 'DELETE FROM pw_items', mode: 'write', confirmed: true },
      headers: { Origin: WEB_URL },
    },
  );
  expect(forged.status()).toBe(403);

  // --- Clean up -------------------------------------------------------------------------------------------
  const removed = await ownerContext.request.delete(
    `${API_URL}/v1/orgs/${orgSlug}/projects/${projectSlug}`,
    { data: { confirmName: `Editor ${run}` }, headers: { Origin: WEB_URL } },
  );
  expect(removed.status()).toBe(204);
  await ownerContext.close();
  await viewerContext.close();
});
