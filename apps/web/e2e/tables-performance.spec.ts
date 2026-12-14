import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { API_URL, WEB_URL, createVerifiedUser, waitForProjectActive } from './support/session';

const execute = promisify(execFile);
async function agentPID() {
  const port = Number(process.env.SPERNIX_E2E_AGENT_PORT ?? 4100);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid performance agent port');
  const result =
    process.platform === 'win32'
      ? await execute(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            `Get-NetTCPConnection -State Listen -LocalPort ${port} | Select-Object -First 1 -ExpandProperty OwningProcess`,
          ],
          { windowsHide: true },
        )
      : await execute('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
  return Number(result.stdout.trim().split(/\r?\n/)[0]);
}
async function rss(pid: number) {
  if (process.platform !== 'win32') {
    const status = await readFile(`/proc/${pid}/status`, 'utf8');
    return Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1]) * 1024;
  }
  const result = await execute(
    'powershell.exe',
    ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`],
    { windowsHide: true },
  );
  return Number(result.stdout.trim());
}
test('Table Editor performance: million-row grid, 5000 HTTP edits and 500000-row streamed import', async ({
  browser,
}) => {
  test.skip(process.env.RUN_TABLE_BENCHMARK !== '1', 'Opt-in performance fixture');
  test.setTimeout(600000);
  const context = await browser.newContext({
    baseURL: WEB_URL,
    viewport: { width: 1500, height: 1000 },
  });
  await createVerifiedUser(context, 'tableperf');
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  const org = new URL(page.url()).pathname.split('/').at(-1)!;
  const created = await context.request.post(`${API_URL}/v1/orgs/${org}/projects`, {
    headers: { Origin: WEB_URL },
    data: {
      name: `Table performance ${Date.now()}`,
      environment: 'DEVELOPMENT',
      tier: 'STARTER',
      postgresVersion: '17',
    },
  });
  expect(created.status()).toBe(201);
  const project = ((await created.json()) as { slug: string }).slug;
  const base = `${API_URL}/v1/orgs/${org}/projects/${project}`;
  await waitForProjectActive(context, base);
  const seed = await context.request.post(`${base}/query`, {
    headers: { Origin: WEB_URL },
    data: {
      mode: 'write',
      timeoutMs: 60000,
      confirmed: true,
      sql: "CREATE TABLE a_million(id integer PRIMARY KEY,label text,n numeric); INSERT INTO a_million SELECT i,'item-'||i::text,i::numeric/1000 FROM generate_series(1,1000000)i; ANALYZE a_million; CREATE TABLE bulk_http(id integer PRIMARY KEY,v text); CREATE TABLE import_http(id integer PRIMARY KEY,v text)",
    },
  });
  expect(seed.ok()).toBe(true);
  expect((await seed.json()).status).toBe('ok');
  const pid = await agentPID(),
    initialRSS = await rss(pid);
  const firstPageRequests: {
    path: string;
    method: string;
    startTime: number;
    responseStart: number;
    responseEnd: number;
  }[] = [];
  let captureFirstPage = true;
  page.on('requestfinished', (request) => {
    if (!captureFirstPage) return;
    const timing = request.timing();
    firstPageRequests.push({
      path: new URL(request.url()).pathname,
      method: request.method(),
      startTime: timing.startTime,
      responseStart: timing.responseStart,
      responseEnd: timing.responseEnd,
    });
  });
  if (process.env.FIRST_PAGE_ONLY === '1') {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.clearBrowserCache');
    await cdp.detach();
  }
  const start = performance.now();
  await page.goto(`/dashboard/${org}/projects/${project}/tables`);
  await page.waitForFunction(
    () => document.querySelector('[data-cell="0:0"]')?.textContent === '1',
    undefined,
    { polling: 'raf' },
  );
  const firstPageMs = Math.round(performance.now() - start);
  captureFirstPage = false;
  if (process.env.FIRST_PAGE_ONLY === '1') {
    const samples = [{ ms: firstPageMs, requests: [...firstPageRequests] }];
    const count = Math.min(5, Math.max(1, Number(process.env.FIRST_PAGE_SAMPLES ?? 1)));
    for (let sample = 1; sample < count; sample++) {
      await page.goto('about:blank');
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.clearBrowserCache');
      await cdp.detach();
      firstPageRequests.length = 0;
      captureFirstPage = true;
      const started = performance.now();
      await page.goto(`/dashboard/${org}/projects/${project}/tables`);
      await page.waitForFunction(
        () => document.querySelector('[data-cell="0:0"]')?.textContent === '1',
        undefined,
        { polling: 'raf' },
      );
      captureFirstPage = false;
      samples.push({
        ms: Math.round(performance.now() - started),
        requests: [...firstPageRequests],
      });
    }
    const ordered = samples.map((s) => s.ms).sort((a, b) => a - b);
    const result = {
      phase: process.env.PROFILE_PHASE ?? 'before',
      millionRows: 1000000,
      firstPageMs,
      medianMs: ordered[Math.floor(ordered.length / 2)],
      samples,
    };
    writeFileSync(
      join(tmpdir(), `spernix-first-page-${result.phase}.json`),
      JSON.stringify(result, null, 2),
      'utf8',
    );
    console.log(
      'First-page navigation',
      JSON.stringify({
        phase: result.phase,
        samples: samples.map((s) => s.ms),
        medianMs: result.medianMs,
      }),
    );
    return;
  }

  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const memory = async () => {
    const data = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(
      data.metrics
        .filter((metric) =>
          ['JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes', 'Documents'].includes(metric.name),
        )
        .map((metric) => [metric.name, metric.value]),
    );
  };
  await cdp.send('HeapProfiler.collectGarbage');
  const browserBefore = await memory();
  await page.getByText('Filters and sort', { exact: false }).first().click();
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  await page.getByLabel('Filter 1 column').selectOption('id');
  await page.getByLabel('Filter 1 operator').selectOption('gte');
  await page.getByLabel('Filter 1 value').fill('900000');
  const filterStart = performance.now();
  await page.getByRole('button', { name: 'Apply view', exact: true }).click();
  await expect(page.locator('[data-cell="0:0"]')).toHaveText('900000');
  const filterMs = Math.round(performance.now() - filterStart);
  await page.getByLabel('Rows per page').selectOption('500');
  await expect(page.locator('[data-cell="0:0"]')).toHaveText('900000');
  const scrollStart = performance.now();
  for (let index = 0; index < 10; index++) {
    await page.getByRole('grid', { name: 'Table rows' }).evaluate((element) => {
      element.scrollTop = 12000;
    });
    await expect(page.getByRole('grid', { name: 'Table rows' }).getByRole('row')).toHaveCount(29);
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await expect(page.locator('[data-cell="0:0"]')).toHaveText(String(900500 + index * 500));
  }
  const tenPagesMs = Math.round(performance.now() - scrollStart);
  await cdp.send('HeapProfiler.collectGarbage');
  const browserAfter = await memory();
  const afterReadsRSS = await rss(pid);
  const changes = Array.from({ length: 5000 }, (_, index) => ({
    kind: 'insert',
    values: { id: String(index + 1), v: 'b'.repeat(220) },
  }));
  const bulkStart = performance.now();
  const bulk = await context.request.post(`${base}/tables/rows/apply`, {
    headers: { Origin: WEB_URL },
    data: { schema: 'public', table: 'bulk_http', operations: changes },
  });
  expect(bulk.ok()).toBe(true);
  expect((await bulk.json()).count).toBe(5000);
  const bulkMs = Math.round(performance.now() - bulkStart);
  const failed = await context.request.post(`${base}/tables/rows/apply`, {
    headers: { Origin: WEB_URL },
    data: {
      schema: 'public',
      table: 'bulk_http',
      operations: [
        { kind: 'insert', values: { id: '99999', v: 'must rollback' } },
        { kind: 'insert', values: { id: '1', v: 'duplicate' } },
      ],
    },
  });
  expect(failed.status()).toBe(400);
  const rollback = await context.request.post(`${base}/tables/rows/page`, {
    headers: { Origin: WEB_URL },
    data: {
      schema: 'public',
      table: 'bulk_http',
      exactCount: true,
      filters: [{ column: 'id', operator: 'eq', value: '99999' }],
    },
  });
  expect((await rollback.json()).exactCount).toBe(0);
  let bytes = 5;
  const payload = 'x'.repeat(48);
  for (let row = 1; row <= 500000; row++) bytes += String(row).length + 50;
  async function* source() {
    yield Buffer.from('id,v\n');
    for (let row = 1; row <= 500000;) {
      let chunk = '';
      for (let index = 0; index < 1000 && row <= 500000; index++, row++)
        chunk += `${row},${payload}\n`;
      yield Buffer.from(chunk);
    }
  }
  const cookie = (await context.cookies(API_URL))
    .map((value) => `${value.name}=${value.value}`)
    .join('; ');
  const metadata = Buffer.from(
    JSON.stringify({
      schema: 'public',
      table: 'import_http',
      format: 'csv',
      mapping: { id: 'id', v: 'v' },
      conflict: 'insert',
      bytes,
    }),
  ).toString('base64url');
  const samples: number[] = [await rss(pid)];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      samples.push(await rss(pid));
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  })();
  const importStart = performance.now();
  let importResult: { valid: boolean; applied: number };
  try {
    const response = await fetch(`${base}/tables/import/run`, {
      method: 'POST',
      headers: {
        Origin: WEB_URL,
        Cookie: cookie,
        'content-type': 'application/octet-stream',
        'x-spernix-table-metadata': metadata,
      },
      body: Readable.from(source()) as unknown as BodyInit,
      duplex: 'half',
    } as RequestInit);
    expect(response.ok).toBe(true);
    importResult = (await response.json()) as { valid: boolean; applied: number };
  } finally {
    sampling = false;
    await sampler;
  }
  const importMs = Math.round(performance.now() - importStart);
  expect(importResult.valid).toBe(true);
  expect(importResult.applied).toBe(500000);
  const mib = (value: number) => Math.round((value / 1024 ** 2) * 100) / 100;
  const metrics = {
    millionRows: 1000000,
    firstPageMs,
    filterMs,
    tenPagesMs,
    browserBefore,
    browserAfter,
    agentInitialMiB: mib(initialRSS),
    agentAfterReadsMiB: mib(afterReadsRSS),
    bulkChanges: 5000,
    bulkMs,
    failedBatchNewRows: 0,
    importRows: 500000,
    importBytes: bytes,
    importMs,
    importMiBPerSecond: Math.round((bytes / 1024 ** 2 / (importMs / 1000)) * 100) / 100,
    agentImportRSSMiB: samples.map(mib),
  };
  writeFileSync(
    join(tmpdir(), 'spernix-table-editor-browser-metrics.json'),
    JSON.stringify(metrics, null, 2),
    'utf8',
  );
  console.log('Table Editor full-stack metrics', JSON.stringify(metrics));
  await context.close();
});
