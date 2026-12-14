import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { createVerifiedUser, API_URL, WEB_URL } from './support/session';
import { waitForEmailLink } from './support/mailpit';
import { expectNoA11yViolations } from './support/axe';
async function capture(page: Page, name: string) {
  const dir = resolve(__dirname, '../../../screenshots/transfer');
  mkdirSync(dir, { recursive: true });
  for (const [theme, width, height] of [
    ['light', 1440, 1000],
    ['dark', 1440, 1000],
    ['light', 390, 844],
  ] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    const modal = await page.getByRole('dialog').isVisible();
    await page.screenshot({
      path: resolve(dir, `${name}-${theme}-${width}.png`),
      fullPage: !modal,
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light' });
}
test('transfer wizard: COPY new project, verified MOVE, reports, quota UI, axe and viewer restrictions', async ({
  browser,
}) => {
  test.setTimeout(600000);
  const owner = await browser.newContext({ baseURL: WEB_URL, acceptDownloads: true });
  await createVerifiedUser(owner, 'transfer-owner');
  const headers = { Origin: WEB_URL },
    post = (path: string, data: unknown) =>
      owner.request.post(API_URL + '/v1' + path, { data, headers });
  const org = await (await post('/orgs', { name: 'Transfer browser ' + Date.now() })).json(),
    base = `/orgs/${org.slug}/projects`,
    sourceName = 'Transfer source ' + Date.now();
  const created = await post(base, {
    name: sourceName,
    environment: 'DEVELOPMENT',
    tier: 'STARTER',
    postgresVersion: '17',
  });
  expect(created.status()).toBe(201);
  const source = await created.json();
  await expect
    .poll(
      async () =>
        (await (await owner.request.get(API_URL + '/v1' + base + '/' + source.slug)).json()).status,
      { timeout: 240000, intervals: [2000] },
    )
    .toBe('ACTIVE');
  const query = async (ref: string, sql: string, mode = 'read') => {
    const r = await post(base + '/' + ref + '/query', { sql, mode, confirmed: true });
    expect(r.ok()).toBe(true);
    return r.json();
  };
  expect(
    (
      await query(
        source.ref,
        "CREATE TABLE pw_events(id serial PRIMARY KEY,created_at timestamptz,note text);INSERT INTO pw_events(created_at,note) VALUES('2026-01-01','old transfer row'),('2026-01-02','new transfer row')",
        'write',
      )
    ).status,
  ).toBe('ok');
  const page = await owner.newPage(),
    path = `/dashboard/${org.slug}/projects/${source.slug}`;
  await page.goto(path + '/transfer');
  await expect(page.getByRole('heading', { name: 'Transfer data', exact: true })).toBeVisible();
  await capture(page, '01-mode');
  await expectNoA11yViolations(page, 'transfer mode');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('New project name').fill('Transfer copied ' + Date.now());
  await capture(page, '02-target');
  await expectNoA11yViolations(page, 'transfer target');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText('public.pw_events', { exact: false }).first()).toBeVisible();
  await capture(page, '03-tables');
  await expectNoA11yViolations(page, 'transfer tables');
  await page.getByRole('button', { name: 'Run dry run', exact: true }).click();
  await expect(page.getByText('Target quota fits:', { exact: false })).toBeVisible({
    timeout: 60000,
  });
  await page.getByRole('button', { name: 'Increase target quota +1 GiB', exact: true }).click();
  await expect(page.getByText(/Extra quota: 1 \/ 10 GiB/)).toBeVisible();
  await page.getByRole('button', { name: 'Run dry run again', exact: true }).click();
  await expect(page.getByText('Target quota fits:', { exact: false })).toBeVisible();
  await capture(page, '04-dry-run');
  await expectNoA11yViolations(page, 'transfer dry run');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await capture(page, '05-confirm-copy');
  await expectNoA11yViolations(page, 'transfer confirm');
  await page.getByRole('button', { name: 'Start COPY', exact: true }).click();
  await expect(page.getByRole('heading', { name: /COPY:/ })).toBeVisible();
  await capture(page, '06-progress');
  await expect(page.getByRole('heading', { name: 'COPY: COMPLETED' })).toBeVisible({
    timeout: 240000,
  });
  await expectNoA11yViolations(page, 'transfer progress');
  const jsonDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON report' }).click();
  const download = await jsonDownload;
  const report = JSON.parse(readFileSync((await download.path())!, 'utf8'));
  expect(report.tables[0].rowsVerified).toBe(2);
  expect(report.tables[0].sourceChecksum).toBe(report.tables[0].targetChecksum);
  expect(JSON.stringify(report)).not.toContain('old transfer row');
  const href = await page
    .getByRole('link', { name: 'Open target query editor' })
    .getAttribute('href');
  const targetSlug = href!.split('/').at(-2)!;
  await page.getByRole('link', { name: 'Open target query editor' }).click();
  await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 60000 });
  await page.evaluate(() => {
    (
      window as unknown as {
        monaco: { editor: { getEditors(): { setValue(sql: string): void }[] } };
      }
    ).monaco.editor
      .getEditors()[0]!
      .setValue('SELECT count(*) AS copied_rows FROM pw_events');
  });
  await page
    .getByRole('toolbar', { name: 'Query' })
    .getByRole('button', { name: 'Run', exact: true })
    .click();
  await expect(
    page.getByRole('grid', { name: 'Result' }).getByRole('gridcell', { name: '2', exact: true }),
  ).toBeVisible();
  const target = await (await owner.request.get(API_URL + '/v1' + base + '/' + targetSlug)).json();
  expect(target.extraQuotaGb).toBe(1);
  await page.goto(path + '/transfer');
  await page.getByRole('radio', { name: /^MOVE/ }).check();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Target project', { exact: true }).selectOption(target.id);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Scope', { exact: true }).selectOption('RANGE');
  await page.getByLabel('Date column', { exact: true }).selectOption('created_at');
  await page.getByLabel('From (UTC, inclusive)').fill('2026-01-01');
  await page.getByLabel('To (UTC, exclusive)').fill('2026-01-02');
  await page.getByLabel('Existing primary keys').selectOption('UPSERT');
  await page.getByRole('button', { name: 'Run dry run', exact: true }).click();
  await expect(page.getByText('Target quota fits:', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page
    .getByLabel('Type source project name: ' + sourceName, { exact: true })
    .fill(sourceName);
  await page.getByRole('checkbox', { name: /I acknowledge the automatic backup/ }).check();
  await page.getByRole('button', { name: 'Start MOVE', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Confirm source deletion', exact: true }),
  ).toBeEnabled({ timeout: 240000 });
  expect((await query(source.ref, 'SELECT count(*) FROM pw_events')).statements[0].rows[0][0]).toBe(
    '2',
  );
  await capture(page, '07-backup-completed');
  await page.getByRole('button', { name: 'Confirm source deletion', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete verified source rows' });
  await dialog
    .getByLabel('Type source project name: ' + sourceName, { exact: true })
    .fill(sourceName);
  await dialog.getByRole('checkbox', { name: /I acknowledge the completed source backup/ }).check();
  await capture(page, '08-second-confirmation');
  await expectNoA11yViolations(page, 'MOVE second confirmation');
  await dialog.getByRole('button', { name: 'Delete verified rows', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'MOVE: COMPLETED' })).toBeVisible({
    timeout: 120000,
  });
  expect(
    (await query(source.ref, 'SELECT id FROM pw_events ORDER BY id')).statements[0].rows,
  ).toEqual([[2]]);
  expect(
    (await query(target.ref, 'SELECT id FROM pw_events ORDER BY id')).statements[0].rows,
  ).toEqual([[1], [2]]);
  const csvDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV report' }).click();
  expect((await csvDownload).suggestedFilename()).toMatch(/\.csv$/);
  await page.goto(path);
  await expect(page.getByRole('progressbar', { name: 'Database storage' })).toBeVisible();
  await capture(page, '09-usage-bars');
  await page.getByRole('button', { name: 'Increase storage', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await capture(page, '10-increase-storage');
  await expectNoA11yViolations(page, 'increase storage dialog');
  await page.keyboard.press('Escape');
  // Render the limit-reached branch with a labelled API fixture; real enforcement is covered in PostgreSQL integration tests.
  await page.route('**/usage', async (route) => {
    const response = await route.fetch();
    const value = await response.json();
    await route.fulfill({
      response,
      json: {
        ...value,
        databaseBytes: value.databaseLimitBytes * 1.03,
        databasePercent: 103,
        readOnly: true,
      },
    });
  });
  await page.reload();
  await expect(page.getByText('Storage limit reached', { exact: true })).toBeVisible();
  await capture(page, '11-limit-reached-fixture');
  await expectNoA11yViolations(page, 'limit reached usage');
  await page.unroute('**/usage');
  const viewer = await browser.newContext({ baseURL: WEB_URL }),
    user = await createVerifiedUser(viewer, 'transfer-viewer');
  await post('/orgs/' + org.slug + '/invitations', { email: user.email, role: 'VIEWER' });
  const token = new URL(await waitForEmailLink(user.email, '/accept-invite')).searchParams.get(
    'token',
  );
  expect(
    (
      await viewer.request.post(API_URL + '/v1/invitations/accept', { headers, data: { token } })
    ).ok(),
  ).toBe(true);
  const vp = await viewer.newPage();
  await vp.goto(path);
  await expect(
    vp
      .getByRole('navigation', { name: 'Project', exact: true })
      .getByRole('link', { name: 'Transfer', exact: true }),
  ).toHaveCount(0);
  await expect(vp.getByRole('link', { name: 'Transfer data', exact: true })).toHaveCount(0);
  await vp.goto(path + '/transfer');
  await expect(vp.getByText('Transfers are hidden for your role')).toBeVisible();
  expect(
    (await viewer.request.get(API_URL + '/v1' + base + '/' + source.ref + '/transfer')).status(),
  ).toBe(403);
  await viewer.close();
  await owner.close();
});
