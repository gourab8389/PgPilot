import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
const shots = 'screenshots/docs';
mkdirSync(shots, { recursive: true });

test('public static docs expose metadata, redirects, sitemap and JSON-LD', async ({
  page,
  request,
}) => {
  const response = await page.goto('/docs');
  expect(response?.status()).toBe(200);
  await expect(page).toHaveURL(/\/docs$/);
  await expect(page.getByRole('heading', { name: 'Introduction', exact: true })).toBeVisible();
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', /\/docs$/);
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
  expect(await (await request.get('/sitemap.xml')).text()).toContain('/docs/database/connecting');
  expect(await (await request.get('/robots.txt')).text()).toContain('Allow: /docs');
  const moved = await request.get('/docs/quickstart', { maxRedirects: 0 });
  expect(moved.status()).toBe(308);
});
test('sidebar navigation, scroll spy and previous/next links work', async ({ page }) => {
  await page.goto('/docs');
  await page
    .locator('.docs-sidebar')
    .getByRole('link', { name: 'Quickstart', exact: true })
    .click();
  await expect(page).toHaveURL(/getting-started\/quickstart$/);
  const toc = page.getByRole('navigation', { name: 'On this page' }).getByRole('link').last();
  const href = await toc.getAttribute('href');
  await toc.click();
  await expect(page.locator(href!)).toBeInViewport();
  await expect(toc).toHaveAttribute('aria-current', 'location');
  await expect(page.getByRole('link', { name: /Edit this page/ })).toHaveAttribute(
    'href',
    /github.com/,
  );
  await expect(page.locator('.docs-page-meta')).toContainText(/Last updated \d{4}-\d{2}-\d{2}/);
  await page.locator('.docs-pagination a').last().click();
  await expect(page).toHaveURL(/core-concepts$/);
});
test('keyboard full-text search shows snippets and works offline', async ({ page, context }) => {
  await page.goto('/docs');
  await page.waitForFunction(() => !!localStorage.getItem('spx-docs-search-v1'));
  await context.setOffline(true);
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search documentation' });
  await dialog.getByRole('searchbox').fill('pooling');
  await expect(dialog.locator('li').first()).toContainText('Database');
  await expect(dialog.locator('li small').first()).not.toBeEmpty();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.locator('li a').nth(1)).toHaveClass('selected');
  await page.screenshot({ path: `${shots}/search.png` });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await context.setOffline(false);
  await page.keyboard.press('Control+k');
  await dialog.getByRole('searchbox').fill('pooling');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/docs\/database\/pooling/);
});
test('language tabs, highlighted filename and clipboard copy work', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/docs/database/connection-strings');
  const tabs = page.getByRole('tablist').first();
  await tabs.getByRole('tab').first().focus();
  await page.keyboard.press('End');
  await expect(tabs.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: `${shots}/tabs.png`, fullPage: true });
  await page.goto('/docs/sdk/installation');
  const code = page.getByRole('figure', { name: 'setup.mjs' });
  await expect(code.locator('.highlighted')).toHaveCount(1);
  await code.getByRole('button', { name: 'Copy code' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('@pg-pilot/js');
});
test('theme and accent persist between docs pages and reloads', async ({ page }) => {
  await page.goto('/docs');
  await page.getByRole('button', { name: 'Theme settings' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
  await page.getByRole('button', { name: 'Theme settings' }).click();
  await page.getByRole('menuitemradio', { name: 'Emerald' }).click();
  await page.keyboard.press('Escape');
  await page.goto('/docs/sdk/querying');
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'emerald');
});
test('mobile drawer traps focus, navigates and has no horizontal overflow', async ({ page }) => {
  for (const width of [320, 390, 412]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/docs');
    const search = await page.getByRole('button', { name: 'Search documentation' }).boundingBox();
    const theme = await page.getByRole('button', { name: 'Theme settings' }).boundingBox();
    expect(search!.x + search!.width).toBeLessThanOrEqual(theme!.x);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/docs');
  await page.getByRole('button', { name: 'Open documentation navigation' }).click();
  const dialog = page.getByRole('dialog', { name: 'Documentation navigation' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('link').last()).toBeFocused();
  await dialog.getByRole('link', { name: 'Quickstart', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `${shots}/mobile-light.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: `${shots}/mobile-dark.png`, fullPage: true });
});
test('unknown docs return 404 with working search and suggested pages', async ({ page }) => {
  expect((await page.goto('/docs/unknown-page-for-test'))?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/could not find/i);
  await expect(page.getByRole('link', { name: /Quickstart/i }).last()).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toHaveCount(1);
});
for (const [label, path] of [
  ['home', '/docs'],
  ['long', '/docs/sdk/querying'],
  ['api', '/docs/reference/api'],
]) {
  for (const mode of ['light', 'dark'] as const) {
    test(`axe ${label} ${mode}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: mode });
      await page.goto(path!);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(mode === 'dark' ? /dark/ : /light/);
      const result = await new AxeBuilder({ page }).analyze();
      expect(
        result.violations.map((v) => ({
          id: v.id,
          help: v.help,
          nodes: v.nodes.map((n) => n.target),
        })),
      ).toEqual([]);
      await page.screenshot({ path: `${shots}/${label}-${mode}.png`, fullPage: true });
    });
  }
}
