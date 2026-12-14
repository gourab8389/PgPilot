import { expect, test } from '@playwright/test';

/** Records <html> state the moment the document is parsed, before React hydrates. */
const RECORD_FIRST_PAINT = () => {
  document.addEventListener('readystatechange', () => {
    if (document.readyState !== 'interactive') return;
    const html = document.documentElement;
    (window as unknown as { __firstPaint: unknown }).__firstPaint = {
      accent: html.dataset.accent,
      dark: html.classList.contains('dark'),
      primary: getComputedStyle(html).getPropertyValue('--primary').trim(),
    };
  });
};

test('the accent cookie is restored before first paint on static pages', async ({
  page,
  context,
}) => {
  await context.addCookies([{ name: 'spx_accent', value: 'rose', url: 'http://localhost:3000' }]);

  const html = await (await page.request.get('/login')).text();
  expect(html).toContain('spx_accent');

  await page.addInitScript(RECORD_FIRST_PAINT);
  await page.goto('/login');
  const firstPaint = await page.evaluate(
    () => (window as unknown as { __firstPaint: { accent: string; primary: string } }).__firstPaint,
  );
  expect(firstPaint.accent).toBe('rose');
  // The first paint already used rose's primary color, not the default violet.
  const resolved = await page.evaluate(() => {
    const probe = (accent: string) => {
      const el = document.createElement('div');
      el.dataset.accent = accent;
      document.body.append(el);
      const value = getComputedStyle(el).getPropertyValue('--primary').trim();
      el.remove();
      return value;
    };
    return { rose: probe('rose'), violet: probe('violet') };
  });
  expect(firstPaint.primary).toBe(resolved.rose);
  expect(firstPaint.primary).not.toBe(resolved.violet);
});

test('dark mode is applied before paint (no flash)', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('theme', 'dark'));
  await page.addInitScript(RECORD_FIRST_PAINT);
  await page.goto('/');
  const firstPaint = await page.evaluate(
    () => (window as unknown as { __firstPaint: { dark: boolean } }).__firstPaint,
  );
  expect(firstPaint.dark).toBe(true);
});

test('an accent chosen in the theme switcher survives a reload', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Theme settings' }).click();
  await page.getByRole('menuitemradio', { name: 'Emerald' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'emerald');
  await page.keyboard.press('Escape');

  expect(await page.evaluate(() => window.localStorage.getItem('spx-accent'))).toBe('emerald');
  expect(await page.evaluate(() => document.cookie)).toContain('spx_accent=emerald');

  await page.addInitScript(RECORD_FIRST_PAINT);
  await page.reload();
  const firstPaint = await page.evaluate(
    () => (window as unknown as { __firstPaint: { accent: string } }).__firstPaint,
  );
  expect(firstPaint.accent).toBe('emerald');
});

test('the theme switcher is keyboard accessible', async ({ page }) => {
  await page.goto('/login');
  const trigger = page.getByRole('button', { name: 'Theme settings' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.type('d'); // menu type-ahead focuses "Dark"
  await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveClass(/dark/);
});
