import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContextOptions } from '@playwright/test';

/** Visual review screenshots, written to <repo>/screenshots (gitignored). */
const OUT_DIR = resolve(__dirname, '..', '..', '..', 'screenshots');
const ACCENTS = ['violet', 'emerald', 'rose'] as const;
const MODES = ['light', 'dark'] as const;
const API = 'http://localhost:4000';
const WEB = 'http://localhost:3000';

let sessionState: BrowserContextOptions['storageState'];
let dashboardPath = '/dashboard';

async function capture(
  browser: Browser,
  name: string,
  path: string,
  options: { accent: string; mode: 'light' | 'dark'; mobile?: boolean; signedIn?: boolean },
) {
  const context = await browser.newContext({
    colorScheme: options.mode,
    viewport: options.mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    deviceScaleFactor: options.mobile ? 2 : 1,
    storageState: options.signedIn ? sessionState : undefined,
  });
  await context.addCookies([{ name: 'spx_accent', value: options.accent, url: WEB }]);
  const page = await context.newPage();
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  if (options.signedIn) {
    await expect(page.getByRole('heading', { name: /Welcome,/ })).toBeVisible();
  }
  await page.screenshot({ path: join(OUT_DIR, `${name}.png`), fullPage: !options.mobile });
  await context.close();
}

test.beforeAll(async ({ browser }) => {
  mkdirSync(OUT_DIR, { recursive: true });
  // One verified-looking demo session for the dashboard shots.
  const context = await browser.newContext();
  const signup = await context.request.post(`${API}/v1/auth/signup`, {
    data: {
      name: 'Ada Lovelace',
      email: `screens-${Date.now()}@example.com`,
      password: 'correct horse battery',
    },
  });
  expect(signup.ok()).toBe(true);
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  dashboardPath = new URL(page.url()).pathname;
  sessionState = await context.storageState();
  await context.close();
});

test('capture pages in light/dark across accents', async ({ browser }) => {
  const pages = [
    { name: 'landing', path: '/' },
    { name: 'login', path: '/login' },
    { name: 'signup', path: '/signup' },
    { name: 'docs', path: '/docs' },
  ];
  for (const accent of ACCENTS) {
    for (const mode of MODES) {
      for (const { name, path } of pages) {
        await capture(browser, `${name}-${mode}-${accent}`, path, { accent, mode });
      }
      await capture(browser, `dashboard-${mode}-${accent}`, dashboardPath, {
        accent,
        mode,
        signedIn: true,
      });
    }
  }
});

test('capture mobile (390px) login and dashboard', async ({ browser }) => {
  for (const mode of MODES) {
    await capture(browser, `mobile-login-${mode}-violet`, '/login', {
      accent: 'violet',
      mode,
      mobile: true,
    });
    await capture(browser, `mobile-dashboard-${mode}-violet`, dashboardPath, {
      accent: 'violet',
      mode,
      mobile: true,
      signedIn: true,
    });
  }
});
