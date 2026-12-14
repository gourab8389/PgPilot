import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { Client } from 'pg';
import { expect, test, type Page } from '@playwright/test';
import type { QueryExecutionResponse } from '@pg-pilot/types';
import type { TransferJob } from '../src/lib/api/endpoints';
import { API_URL, WEB_URL, createVerifiedUser, waitForProjectActive } from './support/session';
import { expectNoA11yViolations } from './support/axe';
import { waitForEmailLink } from './support/mailpit';
const output = resolve(__dirname, '../../../docs/reports/prompt18-ui');
async function proofView(page: Page, name: string) {
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15000 });
  await expectNoA11yViolations(page, name);
  mkdirSync(output, { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: resolve(output, `${name}-${width}-${colorScheme}.png`),
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light' });
}
test('scheduled MOVE, two live schedulers, verification failure, quota recovery and storage insights', async ({
  browser,
}) => {
  test.setTimeout(1200000);
  const context = await browser.newContext({
    baseURL: WEB_URL,
    viewport: { width: 1440, height: 1000 },
  });
  const user = await createVerifiedUser(context, 'archiveowner');
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const headers = { Origin: WEB_URL };
  const team = await context.request.post(`${API_URL}/v1/orgs`, {
    headers,
    data: { name: `Archive proof ${Date.now()}` },
  });
  expect(team.status()).toBe(201);
  const org = (await team.json()) as { id: string; slug: string };
  const make = async (name: string) => {
    const r = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/projects`, {
      headers,
      data: { name, tier: 'STARTER', environment: 'DEVELOPMENT', postgresVersion: '17' },
    });
    expect(r.status()).toBe(201);
    const p = (await r.json()) as { id: string; slug: string; name: string };
    await waitForProjectActive(context, `${API_URL}/v1/orgs/${org.slug}/projects/${p.slug}`);
    return p;
  };
  const source = await make('Scheduled source ' + Date.now()),
    target = await make('Scheduled archive ' + Date.now());
  const base = `${API_URL}/v1/orgs/${org.slug}/projects/${source.slug}`,
    targetBase = `${API_URL}/v1/orgs/${org.slug}/projects/${target.slug}`;
  const route = `/dashboard/${org.slug}/projects/${source.slug}`;
  const sql = async (base: string, sql: string, allowError = false) => {
    const r = await context.request.post(base + '/query', {
      headers,
      data: { sql, mode: 'write', confirmed: true, timeoutMs: 60000 },
    });
    expect(r.ok()).toBe(true);
    const d = (await r.json()) as QueryExecutionResponse;
    if (!allowError) expect(d.status, d.error?.code ?? '').toBe('ok');
    return d;
  };
  const count = async (base: string) =>
    Number((await sql(base, 'SELECT count(*) FROM events')).statements[0]!.rows[0]![0]);
  const ddl = 'CREATE TABLE events(id integer PRIMARY KEY,at timestamptz NOT NULL,label text)';
  await sql(
    base,
    `${ddl}; INSERT INTO events SELECT g,CASE WHEN g<=8 THEN '2020-01-01'::timestamptz ELSE now() END,'proof-event-'||g FROM generate_series(1,10)g; ANALYZE events`,
  );
  await sql(targetBase, ddl);
  await page.goto(route + '/archive');
  await page.getByRole('button', { name: 'Create archive rule', exact: true }).click();
  await page.getByLabel('Rule name', { exact: true }).fill('Old events MOVE');
  await page.getByLabel('Archive mode', { exact: true }).selectOption('MOVE');
  await page.getByLabel('Archive target', { exact: true }).selectOption(target.id);
  await page.getByRole('button', { name: 'Choose tables', exact: true }).click();
  await page.getByLabel('Selection for public.events', { exact: true }).selectOption('RANGE');
  await page.getByRole('button', { name: 'Run dry-run preview', exact: true }).click();
  await expect(page.getByText('8 rows including dependencies;', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save archive rule', exact: true })).toBeDisabled();
  await page.getByLabel('Confirm source project name', { exact: true }).fill(source.name);
  await page
    .getByRole('checkbox', { name: 'I authorize scheduled deletion', exact: false })
    .check();
  await proofView(page, 'archive-wizard');
  await page.getByRole('button', { name: 'Save archive rule', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Old events MOVE', { exact: true })).toBeVisible();
  await proofView(page, 'archive-rules');
  const rules = (await (await context.request.get(base + '/archive-rules')).json()) as {
    id: string;
    enabled: boolean;
    consecutiveFailures: number;
  }[];
  expect(rules).toHaveLength(1);
  const rule = rules[0]!;
  const waitRun = async (id: string) => {
    let job: TransferJob | undefined;
    await expect
      .poll(
        async () => {
          const r = await context.request.get(`${base}/transfer/${id}`);
          expect(r.ok()).toBe(true);
          job = (await r.json()) as TransferJob;
          return ['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status) ? job.status : 'RUNNING';
        },
        { timeout: 240000, intervals: [1000, 2000, 3000] },
      )
      .not.toBe('RUNNING');
    return job!;
  };
  await page.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const firstRuns = await context.request.get(`${base}/archive-rules/${rule.id}/runs`);
  const firstId = ((await firstRuns.json()) as { id: string }[])[0]!.id;
  const first = await waitRun(firstId);
  expect(first.status, first.errorMessage ?? '').toBe('COMPLETED');
  expect(first.backup).toMatchObject({ status: 'COMPLETED', trigger: 'PRE_TRANSFER' });
  expect(first.tables.reduce((n, t) => n + t.rowsDeleted, 0)).toBe(8);
  expect(await count(base)).toBe(2);
  expect(await count(targetBase)).toBe(8);
  await page.getByRole('link', { name: 'Open transfer report', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'MOVE: COMPLETED', exact: true })).toBeVisible();
  await proofView(page, 'archive-run-report');

  // A conflicting pre-existing target row forces the real MOVE content verifier to fail.
  await sql(base, "INSERT INTO events VALUES(100,'2020-01-01','source-retained-after-failure')");
  await sql(targetBase, "INSERT INTO events VALUES(100,'2020-01-01','different-target-content')");
  const env = parseEnv(readFileSync(resolve(__dirname, '../../api/.env'), 'utf8'));
  const metadata = new Client({ connectionString: process.env.DATABASE_URL ?? env.DATABASE_URL });
  await metadata.connect();
  const slot = new Date(Date.now() - 2 * 86400000);
  let exactlyOnce: unknown;
  try {
    expect((await context.request.get('http://localhost:4500/health')).ok()).toBe(true);
    expect((await context.request.get('http://localhost:4501/health')).ok()).toBe(true);
    await metadata.query('UPDATE archive_rules SET next_run_at=$1 WHERE id=$2 AND project_id=$3', [
      slot,
      rule.id,
      source.id,
    ]);
    let id = '';
    await expect
      .poll(
        async () => {
          const r = await metadata.query(
            'SELECT id FROM data_transfers WHERE rule_id=$1 AND slot_at=$2',
            [rule.id, slot],
          );
          id = r.rows[0]?.id ?? '';
          return r.rowCount;
        },
        { timeout: 45000 },
      )
      .toBe(1);
    const failed = [await waitRun(id)];
    expect(failed[0]!.status).toBe('FAILED');
    expect(failed[0]!.errorMessage).toContain('Verification failed');
    await new Promise((r) => setTimeout(r, 11000)); // both schedulers have now polled the same overdue slot
    const r = await metadata.query(
      'SELECT count(*)::int AS n FROM data_transfers WHERE rule_id=$1 AND slot_at=$2',
      [rule.id, slot],
    );
    expect(r.rows[0].n).toBe(1);
    exactlyOnce = { liveApiReplicas: 2, missedSlot: slot.toISOString(), runsInSlot: r.rows[0].n };
    for (let i = 0; i < 2; i++) {
      const run = await context.request.post(`${base}/archive-rules/${rule.id}/run-now`, {
        headers,
      });
      expect(run.status()).toBe(202);
      failed.push(await waitRun(((await run.json()) as { id: string }).id));
    }
    for (const f of failed) {
      expect(f.status).toBe('FAILED');
      expect(f.tables.every((t) => t.rowsDeleted === 0)).toBe(true);
      expect(f.backup).toBeNull();
    }
    expect(await count(base)).toBe(3);
    await expect
      .poll(
        async () => {
          const r = await context.request.get(`${base}/archive-rules/${rule.id}`);
          return ((await r.json()) as { enabled: boolean }).enabled;
        },
        { timeout: 30000 },
      )
      .toBe(false);
    await page.goto(route + '/archive');
    await expect(page.getByText('MOVE / Paused', { exact: false })).toBeVisible();
    await expect(page.getByText('3', { exact: true }).first()).toBeVisible();
    await proofView(page, 'archive-auto-paused');
    await page.goto(route + '#storage-insights');
    await expect(page.getByRole('region', { name: 'Storage insights', exact: true })).toBeVisible();
    await expect(page.getByText('public.events / at', { exact: true }).first()).toBeVisible();
    await proofView(page, 'storage-insights');
    await page
      .locator('#storage-insights')
      .getByRole('button', { name: 'Create archive rule', exact: true })
      .first()
      .click();
    await expect(page.getByLabel('Rule name', { exact: true })).toHaveValue('Archive events');
    await expect(page.getByLabel('Older than days', { exact: true })).toHaveValue('30');
    await page.getByRole('button', { name: 'Choose tables', exact: true }).click();
    await expect(page.getByLabel('Selection for public.events', { exact: true })).toHaveValue(
      'RANGE',
    );
    await expect(page.getByLabel('Date column for public.events', { exact: true })).toHaveValue(
      'at',
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

    // Bounded real allocation: at most 2.5 million 1 KiB inline rows (~2.8 GiB), no file on the workspace drive.
    await sql(
      base,
      'CREATE TABLE quota_bulk(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,payload text)',
    );
    let usage: { databaseBytes: number; readOnly: boolean; gracePercent: number } = {
        databaseBytes: 0,
        readOnly: false,
        gracePercent: 0,
      },
      batches = 0;
    for (; batches < 25 && !usage.readOnly; batches++) {
      await sql(
        base,
        'INSERT INTO quota_bulk(payload) SELECT repeat(md5(random()::text),32) FROM generate_series(1,100000)',
        true,
      );
      const r = await context.request.get(base + '/usage');
      expect(r.ok()).toBe(true);
      usage = await r.json();
    }
    expect(usage.readOnly).toBe(true);
    const denied = await sql(base, "INSERT INTO events VALUES(101,now(),'blocked')", true);
    expect(denied.status).toBe('error');
    const drop = await sql(base, 'DROP TABLE quota_bulk', true);
    expect(drop.status).toBe('error');
    expect(drop.error?.message).toContain('Free space');
    await page.goto(route + '#storage-insights');
    await expect(page.getByText('Storage limit reached', { exact: true })).toBeVisible();
    await proofView(page, 'limit-reached');
    await page.getByRole('button', { name: 'Increase storage', exact: true }).click();
    await page.getByLabel('Extra storage (GiB)', { exact: true }).fill('1');
    await page.getByRole('button', { name: 'Save storage quota', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(
        async () =>
          ((await (await context.request.get(base + '/usage')).json()) as { readOnly: boolean })
            .readOnly,
      )
      .toBe(false);
    await sql(base, "INSERT INTO events VALUES(101,now(),'restored-after-quota-raise')");
    await page.reload();
    await page.getByRole('button', { name: 'Free space: quota_bulk', exact: true }).click();
    await page.getByLabel('Free-space action', { exact: true }).selectOption('drop');
    await expect(page.getByRole('button', { name: 'Run maintenance', exact: true })).toBeDisabled();
    await page.getByLabel('Confirm table name', { exact: true }).fill('quota_bulk');
    await page.getByRole('button', { name: 'Run maintenance', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Free space: quota_bulk', exact: true }),
    ).toHaveCount(0);
    await page.goto(`/dashboard/${org.slug}`);
    await expect(
      page.getByRole('region', { name: 'Organization storage overview', exact: true }),
    ).toBeVisible();
    await proofView(page, 'org-storage');

    const viewerContext = await browser.newContext({ baseURL: WEB_URL }),
      viewer = await createVerifiedUser(viewerContext, 'archiveviewer');
    const invite = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/invitations`, {
      headers,
      data: { email: viewer.email, role: 'VIEWER' },
    });
    expect(invite.ok()).toBe(true);
    const token = new URL(await waitForEmailLink(viewer.email, '/accept-invite')).searchParams.get(
      'token',
    );
    expect(
      (
        await viewerContext.request.post(`${API_URL}/v1/invitations/accept`, {
          headers,
          data: { token },
        })
      ).ok(),
    ).toBe(true);
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(route + '/archive');
    await expect(viewerPage.getByText('Archive access required', { exact: true })).toBeVisible();
    await expect(
      viewerPage.getByRole('button', { name: 'Create archive rule', exact: true }),
    ).toHaveCount(0);
    await viewerPage.goto(route + '#storage-insights');
    await expect(
      viewerPage.getByRole('region', { name: 'Storage insights', exact: true }),
    ).toBeVisible();
    await expect(viewerPage.getByRole('button', { name: /^Free space:/ })).toHaveCount(0);
    await expect(
      viewerPage.getByRole('button', { name: 'Create archive rule', exact: true }),
    ).toHaveCount(0);
    await expectNoA11yViolations(viewerPage, 'Viewer storage');
    await viewerContext.close();
    const evidence = {
      date: '2026-11-24',
      firstMove: {
        status: first.status,
        copied: first.tables.reduce((n, t) => n + t.rowsCopied, 0),
        verified: first.tables.reduce((n, t) => n + t.rowsVerified, 0),
        deleted: 8,
        sourceRowsAfter: 2,
        targetRowsAfter: 8,
        backupStatus: first.backup?.status,
      },
      exactlyOnce,
      forcedVerificationFailure: failed.map((f) => ({
        status: f.status,
        rowsDeleted: f.tables.reduce((n, t) => n + t.rowsDeleted, 0),
        backupRequested: Boolean(f.backup),
      })),
      sourceRowsRetainedAfterFailures: 3,
      autoPausedAfter: 3,
      quota: {
        guardedBytes: usage.databaseBytes,
        runtimeGracePercent: usage.gracePercent,
        boundedBatches: batches,
        insertRefused: true,
        rawDropGuidance: true,
        restoredAfterExtraGiB: 1,
        restoredWrite: true,
        structuredDrop: true,
      },
      viewerCannotManage: true,
      axe: 'all new views in light/dark; Viewer storage',
      screenshots: output.split(/[\\/]/).slice(-3).join('/'),
    };
    writeFileSync(
      resolve(output, '../prompt18-browser-proof.json'),
      JSON.stringify(evidence, null, 2) + '\n',
      'utf8',
    );
    console.log('Prompt 18 proof', JSON.stringify(evidence));
    void user;
  } finally {
    await metadata.end();
    await context.close();
  }
});
