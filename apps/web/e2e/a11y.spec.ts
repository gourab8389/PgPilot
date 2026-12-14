import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

for (const path of ['/login', '/signup']) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${path} has no axe violations (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      const clean = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(clean.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

      // Error state: submit the empty form so validation messages render.
      await page
        .getByRole('button', { name: path === '/login' ? 'Log in' : 'Create account' })
        .click();
      await expect(page.locator('[aria-invalid="true"]').first()).toBeFocused();
      const withErrors = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(withErrors.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    });
  }
}
