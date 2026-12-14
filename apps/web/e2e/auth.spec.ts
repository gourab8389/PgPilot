import { expect, test, type Page } from '@playwright/test';
import { waitForEmailLink } from './support/mailpit';

const run = Date.now();
const email = `pw-${run}@example.com`;
const password = 'correct horse battery';
const newPassword = 'a brand new passphrase';

/** Cookie names JavaScript may see; session tokens are httpOnly and must never appear here. */
const JS_VISIBLE_COOKIES = ['spx_s', 'spx_accent', 'sidebar_state'];
const ALLOWED_STORAGE_KEYS = ['theme', 'spx-accent', 'spx-last-refresh'];

async function logIn(page: Page, withPassword: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(withPassword);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
}

async function logOut(page: Page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
}

test('unauthenticated /dashboard redirects to /login with returnTo', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fdashboard$/);
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});

test('/docs, /pricing and /status load without logging in', async ({ page }) => {
  await page.goto('/docs');
  await expect(page.getByRole('heading', { name: 'Introduction', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Documentation navigation' })).toBeVisible();

  await page.goto('/pricing');
  await expect(page).toHaveURL(/\/docs\/getting-started\/limits-quotas$/);
  await expect(page.getByRole('heading', { name: 'Limits and quotas' })).toBeVisible();
  await page.goto('/status');
  await expect(page.getByRole('heading', { name: 'Status and maintenance' })).toBeVisible();
});

test('signup, verify, logout, login, forgot and reset password', async ({ page, context }) => {
  // Sign up: lands on the personal org dashboard with the verification banner.
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Playwright Tester');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  await expect(page.getByRole('heading', { name: 'Welcome, Playwright' })).toBeVisible();
  await expect(page.getByText('Verify your email address.')).toBeVisible();

  // Session tokens are httpOnly: JavaScript sees only the hint and theme cookies.
  const visibleCookies = (await page.evaluate(() => document.cookie))
    .split('; ')
    .filter(Boolean)
    .map((cookie) => cookie.split('=')[0]);
  expect(visibleCookies).toContain('spx_s');
  for (const name of visibleCookies) expect(JS_VISIBLE_COOKIES).toContain(name);
  const browserCookies = await context.cookies();
  expect(browserCookies.find((c) => c.name === 'spx_at')?.httpOnly).toBe(true);
  expect(browserCookies.find((c) => c.name === 'spx_rt')?.httpOnly).toBe(true);
  const storage = await page.evaluate(() => ({ ...window.localStorage }));
  for (const [key, value] of Object.entries(storage)) {
    expect(ALLOWED_STORAGE_KEYS).toContain(key);
    expect(value).not.toMatch(/eyJ|spx_/); // no JWTs or cookie values
  }

  // Verify the email with the link from Mailpit.
  await page.goto(await waitForEmailLink(email, '/verify-email'));
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  await expect(page.getByRole('heading', { name: 'Welcome, Playwright' })).toBeVisible();
  await expect(page.getByText('Verify your email address.')).toHaveCount(0);

  await logOut(page);
  await logIn(page, password);
  await logOut(page);

  // Forgot password: always the same confirmation.
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  // Reset with the link from Mailpit, then log in with the new password.
  await page.goto(await waitForEmailLink(email, '/reset-password'));
  await page.getByLabel('New password', { exact: true }).fill(newPassword);
  await page.getByLabel('Confirm new password', { exact: true }).fill(newPassword);
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('Password updated')).toBeVisible();

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  // (Next.js also renders a role=alert route announcer, so match by text.)
  await expect(
    page.getByRole('alert').filter({ hasText: 'Invalid email or password' }),
  ).toBeVisible();

  await logIn(page, newPassword);
});
