import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContextOptions } from '@playwright/test';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

/** Storage screenshots, written to <repo>/screenshots (gitignored). */
const OUT_DIR = resolve(__dirname, '..', '..', '..', 'screenshots');
let state: BrowserContextOptions['storageState'];
let base = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(420_000);
  mkdirSync(OUT_DIR, { recursive: true });
  const context = await browser.newContext();
  await createVerifiedUser(context, 'sshots');
  const org = (await (
    await context.request.post(`${API_URL}/v1/orgs`, {
      data: { name: `Storage Shots ${Date.now()}` },
      headers: { Origin: WEB_URL },
    })
  ).json()) as { slug: string };
  const created = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/projects`, {
    data: { name: 'Media DB', environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '17' },
    headers: { Origin: WEB_URL },
  });
  const project = (await created.json()) as { slug: string; ref: string };
  const api = `${API_URL}/v1/orgs/${org.slug}/projects/${project.slug}`;
  await expect
    .poll(async () => ((await (await context.request.get(api)).json()) as { status: string }).status, {
      timeout: 240_000,
      intervals: [2000],
    })
    .toBe('ACTIVE');

  const json = { Origin: WEB_URL };
  for (const body of [
    { name: 'avatars', allowedMimeTypes: ['image/*'], maxFileSizeBytes: 5 * 1024 * 1024 },
    { name: 'uploads', sizeLimitBytes: 500 * 1024 * 1024 },
    { name: 'public-assets', public: true },
  ]) {
    await context.request.post(`${api}/storage/buckets`, { data: body, headers: json });
  }
  const buckets = (await (await context.request.get(`${api}/storage/buckets`)).json()) as {
    id: string;
    name: string;
  }[];
  const uploads = buckets.find((b) => b.name === 'uploads')!;
  const sample = [
    ['reports/2026/q1-summary.pdf', 'application/pdf', 480_000],
    ['reports/2026/q2-summary.pdf', 'application/pdf', 530_000],
    ['logo.png', 'image/png', 18_400],
    ['notes.txt', 'text/plain', 1_200],
    ['backup-plan.md', 'text/markdown', 3_900],
  ] as const;
  for (const [path, contentType, size] of sample) {
    const sign = await context.request.post(`${api}/storage/buckets/${uploads.id}/objects/upload-url`, {
      data: { path, size, contentType },
      headers: json,
    });
    const signed = (await sign.json()) as { url: string; headers: Record<string, string> };
    await fetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: Buffer.alloc(size, 97),
    });
  }
  await context.request.post(`${api}/storage/keys`, {
    data: { name: 'Production uploader', scope: 'BUCKET_LIST', bucketIds: [uploads.id], permission: 'READ_WRITE' },
    headers: json,
  });
  await context.request.post(`${api}/storage/keys`, {
    data: { name: 'Read only analytics', scope: 'PROJECT_ALL', permission: 'READ_ONLY' },
    headers: json,
  });
  base = `/dashboard/${org.slug}/projects/${project.slug}/storage`;
  state = await context.storageState();
  await context.close();
});

for (const [mode, accent] of [
  ['light', 'violet'],
  ['dark', 'emerald'],
] as const) {
  test(`storage screenshots (${mode})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({
      colorScheme: mode,
      viewport: { width: 1440, height: 900 },
      storageState: state,
    });
    await context.addCookies([{ name: 'spx_accent', value: accent, url: WEB_URL }]);
    const page = await context.newPage();
    const shot = (name: string, full = true) =>
      page.screenshot({ path: join(OUT_DIR, `storage-${name}-${mode}.png`), fullPage: full });

    await page.goto(base);
    await expect(page.getByRole('link', { name: 'uploads' }).first()).toBeVisible();
    await expect(page.getByText('S3 name:').first()).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Space' })).toBeVisible();
    await shot('buckets');

    await page.getByRole('button', { name: 'Create bucket' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Create a bucket' });
    await dialog.getByLabel('Bucket name').fill('invoices');
    await dialog.getByLabel('Public bucket').check();
    await dialog.screenshot({ path: join(OUT_DIR, `storage-create-bucket-${mode}.png`) });
    await page.keyboard.press('Escape');

    await page.getByRole('tab', { name: 'Access keys' }).click();
    await expect(page.getByRole('table', { name: 'Access keys' })).toBeVisible();
    await shot('keys');

    await page.getByRole('tab', { name: 'Code snippets' }).click();
    await expect(page.getByLabel('PG Pilot SDK example')).toBeVisible();
    await shot('snippets');

    await page.goto(`${base}/uploads`);
    await expect(page.getByRole('table', { name: 'Files' }).getByText('logo.png')).toBeVisible();
    await shot('files');

    await page.goto(base);
    await page.getByRole('button',{name:'Settings for uploads',exact:true}).click();
    const policies=page.getByRole('dialog',{name:'Bucket settings'});
    await expect(policies.getByRole('heading',{name:'Access policies',exact:true})).toBeVisible();
    await policies.getByLabel('READ',{exact:true}).selectOption('OWNER_ONLY');
    await policies.getByRole('button',{name:'Save access policies',exact:true}).click();
    await expect(policies.getByRole('button',{name:'Save access policies',exact:true})).toBeDisabled();
    await policies.locator('#access-policies-title').scrollIntoViewIfNeeded();
    await policies.screenshot({path:join(OUT_DIR,`storage-access-policies-${mode}.png`)});
    await policies.getByLabel('Role',{exact:true}).selectOption('authenticated');
    await policies.getByLabel('Sample sub').fill('alice');
    await policies.getByLabel('Object path').fill('notes.txt');
    await policies.getByRole('button',{name:'Test access',exact:true}).click();
    await expect(policies.getByRole('status')).toContainText('Deny');
    await policies.getByRole('button',{name:'Test access',exact:true}).scrollIntoViewIfNeeded();
    await policies.screenshot({path:join(OUT_DIR,`storage-test-as-${mode}.png`)});
    await page.keyboard.press('Escape');

    await page.goto(`${base}/uploads`);
    // Upload progress: a throttled connection so the bar is caught mid-way.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: 1_500_000,
    });
    await page.getByTestId('file-input').setInputFiles([
      { name: 'video-teaser.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(14 * 1024 * 1024, 1) },
      { name: 'photos.zip', mimeType: 'application/zip', buffer: Buffer.alloc(10 * 1024 * 1024, 2) },
      { name: 'queued-one.csv', mimeType: 'text/csv', buffer: Buffer.alloc(2 * 1024 * 1024, 3) },
    ]);
    await expect(page.getByTestId('upload-list').getByText('Waiting')).toBeVisible();
    await page.waitForTimeout(3500);
    await shot('upload-progress', false);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await expect(page.getByTestId('upload-list').getByText('Uploaded')).toHaveCount(3, {
      timeout: 60_000,
    });
    await context.close();
  });
}

test('storage screenshots (mobile)', async ({ browser }) => {
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    storageState: state,
  });
  const page = await context.newPage();
  await page.goto(base);
  await expect(page.getByRole('link', { name: 'uploads' }).first()).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Space' })).toBeVisible();
  await page.screenshot({ path: join(OUT_DIR, 'storage-buckets-mobile-dark.png'), fullPage: true });
  await page.goto(`${base}/uploads`);
  await expect(page.getByRole('table', { name: 'Files' }).getByText('logo.png')).toBeVisible();
  await page.screenshot({ path: join(OUT_DIR, 'storage-files-mobile-dark.png'), fullPage: true });
  await page.goto(base);
  await page.getByRole('button',{name:'Settings for uploads',exact:true}).click();
  const policy=page.getByRole('dialog',{name:'Bucket settings'});
  await expect(policy.getByRole('heading',{name:'Access policies',exact:true})).toBeVisible();
  await policy.locator('#access-policies-title').scrollIntoViewIfNeeded();
  await policy.screenshot({path:join(OUT_DIR,'storage-access-policies-mobile-dark.png')});
  await policy.getByRole('button',{name:'Test access',exact:true}).click();
  await policy.getByRole('button',{name:'Test access',exact:true}).scrollIntoViewIfNeeded();
  await policy.screenshot({path:join(OUT_DIR,'storage-test-as-mobile-dark.png')});
  await page.keyboard.press('Escape');
  await page.goto(base);await page.getByRole('tab',{name:'Code snippets'}).click();
  await expect(page.getByLabel('PG Pilot SDK example')).toBeVisible();
  await page.screenshot({path:join(OUT_DIR,'storage-snippets-mobile-dark.png'),fullPage:true});
  await context.close();
});
