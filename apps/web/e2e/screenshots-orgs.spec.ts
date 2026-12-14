import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';
import { waitForEmailLink } from './support/mailpit';
import { API_URL, createVerifiedUser, WEB_URL } from './support/session';

/** Org management and projects screenshots, written to <repo>/screenshots (gitignored). */
const OUT_DIR = resolve(__dirname, '..', '..', '..', 'screenshots');
const ACCENTS = ['violet', 'emerald'] as const;
const MODES = ['light', 'dark'] as const;

let ownerState: BrowserContextOptions['storageState'];
let orgSlug = '';

interface Shot {
  name: string;
  path: string;
  /** Prepares the page (open a dialog, switch a tab...) and waits until it is ready. */
  prepare: (page: Page) => Promise<void>;
  fullPage?: boolean;
}

async function capture(
  browser: Browser,
  shot: Shot,
  options: { accent: string; mode: 'light' | 'dark'; mobile?: boolean },
) {
  const context = await browser.newContext({
    colorScheme: options.mode,
    viewport: options.mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    deviceScaleFactor: options.mobile ? 2 : 1,
    storageState: ownerState,
  });
  await context.addCookies([{ name: 'spx_accent', value: options.accent, url: WEB_URL }]);
  const page = await context.newPage();
  await page.goto(shot.path);
  await shot.prepare(page);
  await page.waitForLoadState('networkidle');
  const suffix = options.mobile
    ? `${options.mode}-${options.accent}-mobile`
    : `${options.mode}-${options.accent}`;
  await page.screenshot({
    path: join(OUT_DIR, `${shot.name}-${suffix}.png`),
    fullPage: (shot.fullPage ?? true) && !options.mobile,
  });
  await context.close();
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  mkdirSync(OUT_DIR, { recursive: true });
  const headers = { Origin: WEB_URL };

  const ownerContext = await browser.newContext();
  await createVerifiedUser(ownerContext, 'shots-owner');
  const api = ownerContext.request;
  const org = await api.post(`${API_URL}/v1/orgs`, {
    data: { name: `Acme Analytics ${Date.now() % 100_000}` },
    headers,
  });
  expect(org.ok()).toBe(true);
  orgSlug = (await org.json()).slug;
  const base = `${API_URL}/v1/orgs/${orgSlug}`;

  for (const project of [
    { name: 'Billing API', environment: 'PRODUCTION', tier: 'DEDICATED' },
    {
      name: 'Analytics Warehouse',
      environment: 'PRODUCTION',
      tier: 'DEDICATED',
      postgresVersion: '16',
    },
    { name: 'Staging', environment: 'DEVELOPMENT', tier: 'STARTER' },
    { name: 'Prototype', environment: 'DEVELOPMENT', tier: 'STARTER', postgresVersion: '16' },
  ]) {
    expect((await api.post(`${base}/projects`, { data: project, headers })).ok()).toBe(true);
  }

  // One teammate who joins, and two invitations left pending.
  const memberContext = await browser.newContext();
  const member = await createVerifiedUser(memberContext, 'shots-member');
  for (const [email, role] of [
    [member.email, 'DEVELOPER'],
    [`grace-${Date.now()}@example.com`, 'VIEWER'],
    [`linus-${Date.now()}@example.com`, 'ADMIN'],
  ]) {
    expect((await api.post(`${base}/invitations`, { data: { email, role }, headers })).ok()).toBe(
      true,
    );
  }
  const token = new URL(await waitForEmailLink(member.email, '/accept-invite')).searchParams.get(
    'token',
  );
  const accepted = await memberContext.request.post(`${API_URL}/v1/invitations/accept`, {
    data: { token },
    headers,
  });
  expect(accepted.ok()).toBe(true);

  ownerState = await ownerContext.storageState();
  await ownerContext.close();
  await memberContext.close();
});

function shots(): Shot[] {
  const org = `/dashboard/${orgSlug}`;
  const heading = (page: Page, name: string) =>
    expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  return [
    {
      name: 'members',
      path: `${org}/members`,
      prepare: async (p) => {
        await heading(p, 'Members');
        await expect(p.getByText('(you)').filter({ visible: true }).first()).toBeVisible();
      },
    },
    {
      name: 'invite-dialog',
      path: `${org}/members`,
      fullPage: false,
      prepare: async (p) => {
        await heading(p, 'Members');
        await p.getByRole('button', { name: 'Invite member' }).click();
        await expect(p.getByRole('dialog', { name: 'Invite a member' })).toBeVisible();
      },
    },
    {
      name: 'audit-log',
      path: `${org}/audit-log`,
      prepare: async (p) => {
        await heading(p, 'Audit log');
        await expect(p.getByText('Created project').first()).toBeVisible();
        await p
          .getByRole('button', { name: /Details for Accepted invitation/ })
          .first()
          .click();
      },
    },
    {
      name: 'projects-grid',
      path: `${org}/projects`,
      prepare: async (p) => {
        await heading(p, 'Projects');
        await expect(p.getByRole('link', { name: /Billing API/ })).toBeVisible();
      },
    },
    {
      name: 'projects-list',
      path: `${org}/projects`,
      prepare: async (p) => {
        await heading(p, 'Projects');
        await p.getByRole('radio', { name: 'List view' }).click();
        await expect(p.getByRole('link', { name: /Billing API/ })).toBeVisible();
      },
    },
    {
      name: 'new-project-dialog',
      path: `${org}/projects`,
      fullPage: false,
      prepare: async (p) => {
        await heading(p, 'Projects');
        await p.getByRole('button', { name: 'New project' }).click();
        const dialog = p.getByRole('dialog', { name: 'New project' });
        await dialog.getByLabel('Project name').fill('Payments');
        await dialog.getByRole('button', { name: 'Continue' }).click();
        await expect(dialog.getByText('Step 2 of 3: Configuration')).toBeVisible();
      },
    },
    {
      name: 'project-detail',
      path: `${org}/projects/billing-api`,
      prepare: async (p) => {
        await heading(p, 'Billing API');
        await expect(p.getByText('Created by')).toBeVisible();
      },
    },
    {
      name: 'settings-danger-zone',
      path: `${org}/settings`,
      prepare: async (p) => {
        await heading(p, 'Settings');
        await expect(p.getByText('Danger zone')).toBeVisible();
      },
    },
  ];
}

test('capture org management and projects pages', async ({ browser }) => {
  test.setTimeout(300_000);
  for (const accent of ACCENTS) {
    for (const mode of MODES) {
      for (const shot of shots()) await capture(browser, shot, { accent, mode });
    }
  }
});

test('capture projects and members at mobile width (390px)', async ({ browser }) => {
  test.setTimeout(120_000);
  const mobile = shots().filter((s) => s.name === 'projects-grid' || s.name === 'members');
  for (const mode of MODES) {
    for (const shot of mobile) {
      await capture(
        browser,
        { ...shot, name: shot.name === 'projects-grid' ? 'projects' : shot.name },
        {
          accent: 'violet',
          mode,
          mobile: true,
        },
      );
    }
  }
});
