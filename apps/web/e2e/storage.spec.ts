import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './support/axe';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

// The real S3 client of the AWS SDK, taken from the storage package (the web app does not use it).
const requireStorage = createRequire(resolve(__dirname, '../../../packages/storage/package.json'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const s3 = requireStorage('@aws-sdk/client-s3') as any;
const ENGINE = process.env.STORAGE_TEST_ENDPOINT ?? 'http://127.0.0.1:3900';

/** Drops files on the list the way a browser does when a user drags them in. */
async function dropFiles(page: Page, files: { name: string; content: string; type: string }[]) {
  const dataTransfer = await page.evaluateHandle((list) => {
    const transfer = new DataTransfer();
    for (const file of list)
      transfer.items.add(new File([file.content], file.name, { type: file.type }));
    return transfer;
  }, files);
  for (const type of ['dragenter', 'dragover', 'drop']) {
    await page.dispatchEvent('[data-testid=drop-zone]', type, { dataTransfer });
  }
}

test('storage: bucket, drag and drop upload, download, scoped key with a real S3 client, revoke, delete', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const run = Date.now();
  const context = await browser.newContext({ baseURL: WEB_URL, acceptDownloads: true });
  await createVerifiedUser(context, 'sowner');
  const org = (await (
    await context.request.post(`${API_URL}/v1/orgs`, {
      data: { name: `Storage Team ${run}` },
      headers: { Origin: WEB_URL },
    })
  ).json()) as { slug: string };
  const created = await context.request.post(`${API_URL}/v1/orgs/${org.slug}/projects`, {
    data: {
      name: `Stored ${run}`,
      environment: 'DEVELOPMENT',
      tier: 'STARTER',
      postgresVersion: '17',
    },
    headers: { Origin: WEB_URL },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()) as { slug: string; ref: string };
  const projectUrl = `${API_URL}/v1/orgs/${org.slug}/projects/${project.slug}`;
  await expect
    .poll(
      async () =>
        ((await (await context.request.get(projectUrl)).json()) as { status: string }).status,
      {
        timeout: 240_000,
        intervals: [2000],
      },
    )
    .toBe('ACTIVE');

  const page = await context.newPage();
  await page.goto(`/dashboard/${org.slug}/projects/${project.slug}/storage`);

  // --- Empty state, then create a bucket -------------------------------------------------------
  await expect(page.getByText('No buckets yet')).toBeVisible();
  await expectNoA11yViolations(page, 'empty storage tab');
  await page.getByRole('button', { name: 'Create bucket' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create a bucket' });
  await dialog.getByLabel('Bucket name').fill('Bad Name!');
  await expect(dialog.getByText(/Use 3 to 40 lowercase/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create bucket' })).toBeDisabled();
  await dialog.getByLabel('Bucket name').fill('avatars');
  await dialog.getByLabel('Public bucket').check();
  await expect(
    dialog.getByText('Everything in this bucket becomes readable by anyone'),
  ).toBeVisible();
  await dialog.getByLabel('Public bucket').uncheck();
  await dialog.getByRole('button', { name: 'Create bucket' }).click();
  await expect(page.getByRole('link', { name: 'avatars' }).first()).toBeVisible();
  await expect(page.getByText('Private').first()).toBeVisible();
  await expectNoA11yViolations(page, 'bucket list');

  // --- Drag and drop upload, progress, listing --------------------------------------------------
  await page.getByRole('link', { name: 'avatars' }).first().click();
  await expect(page.getByRole('heading', { name: 'avatars' })).toBeVisible();
  await expect(page.getByText('This bucket is empty')).toBeVisible();
  await dropFiles(page, [
    { name: 'dragged.txt', content: 'hello from a drag and drop', type: 'text/plain' },
  ]);
  await expect(page.getByTestId('upload-list').getByText('Uploaded')).toBeVisible({
    timeout: 30_000,
  });
  const files = page.getByRole('table', { name: 'Files' });
  await expect(files.getByText('dragged.txt')).toBeVisible();
  await expect(files.getByText('26 B')).toBeVisible();
  await expectNoA11yViolations(page, 'file browser with an upload');

  // A second file through the file picker, then a folder.
  await page.getByTestId('file-input').setInputFiles({
    name: 'picked.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# picked'),
  });
  await expect(files.getByText('picked.md')).toBeVisible({ timeout: 30_000 });

  // --- Preview, download, copy a link -------------------------------------------------------------
  await files.getByRole('button', { name: 'dragged.txt', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('Contents of dragged.txt')).toContainText(
    'hello from a drag and drop',
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for dragged.txt' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('dragged.txt');
  expect(readFileSync(await download.path(), 'utf8')).toBe('hello from a drag and drop');

  // --- Rename (move into a folder) -----------------------------------------------------------------
  await page.getByRole('button', { name: 'Actions for picked.md' }).click();
  await page.getByRole('menuitem', { name: 'Rename or move' }).click();
  await page.getByLabel('New path').fill('notes/renamed.md');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(files.getByRole('button', { name: 'notes', exact: true })).toBeVisible();
  await files.getByRole('button', { name: 'notes', exact: true }).click();
  await expect(files.getByText('renamed.md')).toBeVisible();
  await page.getByRole('navigation').getByRole('button', { name: 'avatars' }).click();

  // --- A scoped key, used with a real S3 client ----------------------------------------------------------
  await page.goto(`/dashboard/${org.slug}/projects/${project.slug}/storage`);
  await page.getByRole('tab', { name: 'Access keys' }).click();
  await expect(page.getByText('No keys yet')).toBeVisible();
  await page.getByRole('button', { name: 'Create key' }).first().click();
  const keyDialog = page.getByRole('dialog', { name: 'Create an access key' });
  await keyDialog.getByLabel('Name').fill('CI uploader');
  await keyDialog.getByLabel('Only the buckets I choose').check();
  await keyDialog.getByRole('group', { name: 'Buckets' }).getByLabel('avatars').check();
  await keyDialog.getByLabel('Read and write').check();
  await keyDialog.getByRole('button', { name: 'Create key' }).click();
  const secretDialog = page.getByRole('dialog', { name: /created/ });
  await expect(secretDialog.getByText('You won’t see this secret again')).toBeVisible();
  await expectNoA11yViolations(page, 'create key secret dialog');
  const accessKeyId = await secretDialog
    .getByRole('textbox', { name: 'Access key ID' })
    .inputValue();
  const secretAccessKey = await secretDialog
    .getByRole('textbox', { name: 'Secret access key' })
    .inputValue();
  await secretDialog.getByRole('button', { name: 'I’ve saved the secret' }).click();
  // The secret is gone from the page, and the list never has it.
  await expect(page.getByText(secretAccessKey)).toHaveCount(0);
  await expect(
    page.getByRole('table', { name: 'Access keys' }).getByText(accessKeyId),
  ).toBeVisible();

  const buckets = (await (await context.request.get(`${projectUrl}/storage/buckets`)).json()) as {
    name: string;
    s3Name: string;
  }[];
  const s3Name = buckets.find((b) => b.name === 'avatars')!.s3Name;
  const client = new s3.S3Client({
    endpoint: ENGINE,
    region: 'garage',
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  await client.send(
    new s3.PutObjectCommand({ Bucket: s3Name, Key: 'from-sdk.txt', Body: 'put by the real SDK' }),
  );
  const read = await client.send(new s3.GetObjectCommand({ Bucket: s3Name, Key: 'dragged.txt' }));
  expect(await read.Body!.transformToString()).toBe('hello from a drag and drop');

  // A second bucket the key was not given.
  await context.request.post(`${projectUrl}/storage/buckets`, {
    data: { name: 'private-docs' },
    headers: { Origin: WEB_URL },
  });
  const all = (await (await context.request.get(`${projectUrl}/storage/buckets`)).json()) as {
    name: string;
    s3Name: string;
  }[];
  const other = all.find((b) => b.name === 'private-docs')!.s3Name;
  await expect(client.send(new s3.ListObjectsV2Command({ Bucket: other }))).rejects.toMatchObject({
    name: 'AccessDenied',
  });

  // --- Revoke: the key stops working ----------------------------------------------------------------------
  await page.getByRole('button', { name: 'Revoke CI uploader' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByRole('table', { name: 'Access keys' }).getByText('Revoked')).toBeVisible();
  await expect(
    client.send(new s3.GetObjectCommand({ Bucket: s3Name, Key: 'dragged.txt' })),
  ).rejects.toBeTruthy();

  // --- Code snippets name the project's endpoint -----------------------------------------------------------
  await page.getByRole('tab', { name: 'Code snippets' }).click();
  await expect(page.getByLabel('PG Pilot SDK example')).toContainText('@pg-pilot/js');
  await page.getByRole('tab', { name: 'AWS SDK for JS' }).click();
  await expect(page.getByLabel('JavaScript example')).toContainText(ENGINE);
  await page.getByRole('tab', { name: 'boto3 (Python)' }).click();
  await expect(page.getByLabel('Python example')).toContainText('boto3.client');
  await expectNoA11yViolations(page, 'code snippets');
  await page.setViewportSize({ width: 390, height: 844 });
  const languages = page.getByRole('tablist', { name: 'Language' });
  const strip = await languages.evaluate((el) => ({
    available: el.parentElement!.clientWidth,
    total: el.parentElement!.scrollWidth,
    overflow: getComputedStyle(el.parentElement!).overflowX,
  }));
  expect(strip.total).toBeGreaterThan(strip.available);
  expect(strip.overflow).toBe('auto');
  await page.getByRole('tab', { name: 'curl', exact: true }).click();
  const copySnippet = page.getByRole('button', { name: 'Copy curl snippet' });
  await copySnippet.scrollIntoViewIfNeeded();
  const copyBounds = await copySnippet.boundingBox();
  const codeBounds = await page.getByLabel('curl example').boundingBox();
  expect(copyBounds!.y + copyBounds!.height).toBeLessThanOrEqual(codeBounds!.y);
  await page.screenshot({ path: 'screenshots/docs/storage-snippets-mobile.png' });
  await page.setViewportSize({ width: 1280, height: 720 });

  // --- Delete the bucket with typed confirmation ---------------------------------------------------------------
  await page.getByRole('tab', { name: 'Buckets' }).click();
  await page.getByRole('button', { name: 'Settings for avatars' }).click();
  const settings = page.getByRole('dialog', { name: 'Bucket settings' });
  // Includes the out-of-band S3 write, beyond the earlier dashboard list cache.
  await expect(settings).toContainText('and its 3 file(s)');
  await expect(
    settings.getByRole('heading', { name: 'Access policies', exact: true }),
  ).toBeVisible();
  await settings.getByLabel('READ', { exact: true }).selectOption('AUTHENTICATED');
  await settings.getByRole('button', { name: 'Save access policies', exact: true }).click();
  await expect(
    settings.getByRole('button', { name: 'Save access policies', exact: true }),
  ).toBeDisabled();
  await settings.getByLabel('Object path').fill('dragged.txt');
  await settings.getByRole('button', { name: 'Test access', exact: true }).click();
  await expect(settings.getByRole('status')).toContainText('Deny');
  await expect(settings.getByRole('status')).toContainText('Choose authenticated');
  await expect(settings).toContainText('Overwriting preserves its existing owner.');
  const keyResponse = await context.request.post(`${projectUrl}/api-keys/reveal`, {
    headers: { Origin: WEB_URL },
  });
  const projectKeys = await keyResponse.json();
  const requireSdk = createRequire(resolve(__dirname, '../../../packages/sdk/package.json'));
  const { createClient } = requireSdk('./dist/cjs/index.cjs');
  const sdkFiles = createClient(
    `http://127.0.0.1:4200/p/${project.ref}`,
    projectKeys.anonKey,
  ).storage.from('avatars');
  expect((await sdkFiles.download('dragged.txt')).error?.status).toBe(403);
  await settings.getByLabel('READ', { exact: true }).selectOption('ANON');
  await settings.getByRole('button', { name: 'Save access policies', exact: true }).click();
  await expect(
    settings.getByRole('button', { name: 'Save access policies', exact: true }),
  ).toBeDisabled();
  await settings.getByRole('button', { name: 'Test access', exact: true }).click();
  await expect(settings.getByRole('status')).toContainText('Allow');
  expect((await sdkFiles.download('dragged.txt')).error).toBeNull();
  await expectNoA11yViolations(page, 'access policies and test-as');
  const remove = settings.getByRole('button', { name: 'Delete bucket' });
  await expect(remove).toBeDisabled();
  await settings.getByLabel(/Type avatars to confirm/).fill('avatars');
  await expect(remove).toBeDisabled(); // it still holds files
  await settings.getByLabel('Delete it even though it still has files').check();
  await expect(remove).toBeEnabled();
  await remove.click();
  await expect(page.getByRole('link', { name: 'avatars' })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole('link', { name: 'private-docs' }).first()).toBeVisible();

  // The org Storage page shows the project, and the palette finds Storage.
  await page.goto(`/dashboard/${org.slug}/storage`);
  await expect(page.getByRole('heading', { name: 'Storage' })).toBeVisible();
  await expect(page.getByRole('link', { name: `Stored ${run}` })).toBeVisible();
  await expectNoA11yViolations(page, 'org storage page');

  await context.close();
});
