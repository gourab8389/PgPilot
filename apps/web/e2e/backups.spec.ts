import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from './support/axe';
import { waitForEmailLink } from './support/mailpit';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

test('backups: create, download, restore to a new project, export, schedule, delete; viewers see none', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const run = Date.now();

  // --- A team org with a project holding some data -------------------------------------------
  const ownerContext = await browser.newContext({ baseURL: WEB_URL, acceptDownloads: true });
  await createVerifiedUser(ownerContext, 'bowner');
  const org = await ownerContext.request.post(`${API_URL}/v1/orgs`, {
    data: { name: `Backup Team ${run}` },
    headers: { Origin: WEB_URL },
  });
  const orgSlug = ((await org.json()) as { slug: string }).slug;
  const projectName = `Backed ${run}`;
  const created = await ownerContext.request.post(`${API_URL}/v1/orgs/${orgSlug}/projects`, {
    data: { name: projectName, environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '17' },
    headers: { Origin: WEB_URL },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()) as { slug: string; ref: string };
  const base = `${API_URL}/v1/orgs/${orgSlug}/projects`;
  const query = async (ref: string, sql: string, mode: 'read' | 'write' = 'read') =>
    (
      await ownerContext.request.post(`${base}/${ref}/query`, {
        data: { sql, mode, confirmed: true },
        headers: { Origin: WEB_URL },
      })
    ).json() as Promise<{ status: string; statements: { rows: unknown[][] }[] }>;

  // The project needs to be ACTIVE before queries work.
  await expect
    .poll(
      async () => {
        const res = await ownerContext.request.get(`${base}/${project.slug}`);
        return ((await res.json()) as { status: string }).status;
      },
      { timeout: 240_000, intervals: [2000] },
    )
    .toBe('ACTIVE');
  const seeded = await query(
    project.ref,
    "CREATE TABLE pw_notes (id serial PRIMARY KEY, body text); INSERT INTO pw_notes (body) VALUES ('first, with a comma'), ('second \"quoted\"'), (NULL); CREATE VIEW pw_notes_v AS SELECT * FROM pw_notes",
    'write',
  );
  expect(seeded.status).toBe('ok');

  // --- A viewer, who must see nothing of this ------------------------------------------------
  const viewerContext = await browser.newContext({ baseURL: WEB_URL });
  const viewer = await createVerifiedUser(viewerContext, 'bviewer');
  await ownerContext.request.post(`${API_URL}/v1/orgs/${orgSlug}/invitations`, {
    data: { email: viewer.email, role: 'VIEWER' },
    headers: { Origin: WEB_URL },
  });
  const token = new URL(await waitForEmailLink(viewer.email, '/accept-invite')).searchParams.get(
    'token',
  );
  await viewerContext.request.post(`${API_URL}/v1/invitations/accept`, {
    data: { token },
    headers: { Origin: WEB_URL },
  });

  const page = await ownerContext.newPage();
  await page.goto(`/dashboard/${orgSlug}/projects/${project.slug}/backups`);
  await expect(
    page.getByRole('heading', { name: 'Backups' }).or(page.getByText('Backups').first()),
  ).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText('No backups yet')).toBeVisible();

  // --- Create a full backup and wait for COMPLETED -------------------------------------------
  await page.getByRole('button', { name: 'Create backup' }).click();
  const createDialog = page.getByRole('dialog', { name: 'Create a backup' });
  await expect(createDialog.getByText('complete, encrypted copy')).toBeVisible();
  await expect(createDialog.getByRole('radio', { name: /Full backup/ })).toBeChecked();
  await expectNoA11yViolations(page, 'create backup dialog');
  await createDialog.getByRole('button', { name: 'Create backup' }).click();
  const backups = page.getByRole('table', { name: 'Backups' });
  await expect(backups.getByText('Completed')).toBeVisible({ timeout: 180_000 });
  await expect(backups.getByText('Full')).toBeVisible();

  // --- Download: the file is the decrypted dump ----------------------------------------------
  const downloading = page.waitForEvent('download');
  await backups.getByRole('button', { name: /^Download backup/ }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toMatch(/\.dump$/);
  const saved = await file.path();
  expect(readFileSync(saved!).subarray(0, 5).toString()).toBe('PGDMP');

  // --- Restore into a NEW project and see the same data --------------------------------------
  await backups.getByRole('button', { name: /^Restore backup/ }).click();
  const restore = page.getByRole('dialog', { name: 'Restore to a new project' });
  await expect(restore.getByText(/The original is not changed|is not changed/)).toBeVisible();
  await expectNoA11yViolations(page, 'restore dialog');
  await restore.getByLabel('New project name').fill(`Restored ${run}`);
  await restore.getByRole('button', { name: 'Restore to new project' }).click();
  await expect(page.getByRole('dialog', { name: 'Restoring your backup' })).toBeVisible();
  const open = page.getByRole('link', { name: 'Open the new project' });
  await expect(open).toBeVisible({ timeout: 300_000 });
  const href = (await open.getAttribute('href'))!;
  const restoredSlug = href.split('/').pop()!;
  const restored = await ownerContext.request.get(`${base}/${restoredSlug}`);
  const restoredRef = ((await restored.json()) as { ref: string }).ref;
  expect(restoredRef).not.toBe(project.ref);
  const rows = await query(restoredRef, 'SELECT count(*)::int AS n FROM pw_notes');
  expect(rows.statements[0]?.rows).toEqual([[3]]);
  const view = await query(
    restoredRef,
    "SELECT count(*)::int FROM pg_views WHERE viewname = 'pw_notes_v'",
  );
  expect(view.statements[0]?.rows).toEqual([[1]]);
  const original = await query(project.ref, 'SELECT count(*)::int AS n FROM pw_notes');
  expect(original.statements[0]?.rows).toEqual([[3]]);
  await page.keyboard.press('Escape');

  // --- Export CSV ----------------------------------------------------------------------------
  await page.getByRole('radio', { name: 'CSV files in a zip' }).check();
  await expect(page.getByText('it is not a backup')).toBeVisible();
  await page.getByRole('checkbox', { name: 'public.pw_notes' }).check();
  await page.getByRole('button', { name: 'Create export' }).click();
  const exportsTable = page.getByRole('table', { name: 'Exports' });
  await expect(exportsTable.getByText('Completed')).toBeVisible({ timeout: 120_000 });
  await expect(exportsTable.getByText('in 24 h')).toBeVisible();
  const exporting = page.waitForEvent('download');
  await exportsTable.getByRole('button', { name: /^Download export/ }).click();
  const zip = await exporting;
  expect(zip.suggestedFilename()).toMatch(/\.zip$/);
  expect(
    readFileSync((await zip.path())!)
      .subarray(0, 2)
      .toString(),
  ).toBe('PK');

  // --- Schedule ------------------------------------------------------------------------------
  await page.getByRole('switch', { name: 'Enable automatic backups' }).check();
  await page.getByLabel('Keep for (days)').fill('14');
  await page.getByRole('button', { name: 'Save schedule' }).click();
  await expect(page.getByText('Automatic backups are on')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Enable automatic backups' })).toBeChecked();
  await expect(page.getByLabel('Keep for (days)')).toHaveValue('14');
  await expect(page.getByText('Next run:')).toBeVisible();

  await expectNoA11yViolations(page, 'backups tab');

  // --- Delete the backup ---------------------------------------------------------------------
  await page.getByRole('button', { name: /^Delete backup/ }).click();
  await page
    .getByRole('alertdialog', { name: 'Delete this backup?' })
    .getByRole('button', { name: 'Delete backup' })
    .click();
  await expect(page.getByText('No backups yet')).toBeVisible();

  // --- A viewer sees none of it --------------------------------------------------------------
  const viewerPage = await viewerContext.newPage();
  await viewerPage.goto(`/dashboard/${orgSlug}/projects/${project.slug}`);
  await expect(viewerPage.getByRole('navigation', { name: 'Project' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(viewerPage.getByRole('link', { name: 'Backups' })).toHaveCount(0);
  await viewerPage.goto(`/dashboard/${orgSlug}/projects/${project.slug}/backups`);
  await expect(viewerPage.getByText('Backups are hidden for your role')).toBeVisible();
  for (const path of ['backups', 'exports', 'backup-schedule']) {
    expect((await viewerContext.request.get(`${base}/${project.ref}/${path}`)).status()).toBe(403);
  }

  // --- Clean up ------------------------------------------------------------------------------
  for (const slug of [project.slug, restoredSlug]) {
    const removed = await ownerContext.request.delete(`${base}/${slug}`, {
      data: { confirmName: slug === project.slug ? projectName : `Restored ${run}` },
      headers: { Origin: WEB_URL },
    });
    expect(removed.status()).toBe(204);
  }
  await ownerContext.close();
  await viewerContext.close();
});
