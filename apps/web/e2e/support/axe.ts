import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Runs axe (WCAG 2.2 AA) on the current page in light and dark mode. */
export async function expectNoA11yViolations(page: Page, label: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.bringToFront();
    await page.emulateMedia({ colorScheme });
    // Dialog enter/exit fades can temporarily blend foregrounds with the old overlay.
    // Audit the settled UI; leave perpetual progress indicators running.
    await page.evaluate(async () => {
      await Promise.race([
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 100)),
      ]);
      await Promise.race([
        Promise.all(
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.playState === 'running' &&
                animation.effect?.getComputedTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished.catch(() => undefined)),
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      ]);
    });
    const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(
      result.violations.map(
        (v) =>
          `${label} (${colorScheme}) ${v.id}: ${v.help} -> ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
      ),
    ).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}
