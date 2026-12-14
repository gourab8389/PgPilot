import { expect, test } from '@playwright/test';
import { createVerifiedUser } from './support/session';

/** Real provisioning through the agent: create -> Active, pause, resume, delete. */
test('project lifecycle: provision, pause, resume, delete', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext();
  await createVerifiedUser(context, 'lifecycle');
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);
  const orgPath = new URL(page.url()).pathname;
  const name = `Lifecycle ${Date.now()}`;

  await page.goto(`${orgPath}/projects`);
  await page.getByRole('button', { name: 'New project' }).first().click();
  const wizard = page.getByRole('dialog', { name: 'New project' });
  await wizard.getByLabel('Project name').fill(name);
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('button', { name: 'Create project' }).click();

  const status = page.getByRole('main').getByText(/^(Queued|Provisioning|Active|Paused|Deleting)$/);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(status.first()).toHaveText('Active', { timeout: 120_000 });
  await expect(page.getByText('Max connections')).toBeVisible();
  await expect(page.getByText('127.0.0.1')).toHaveCount(0); // no host shown

  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(status.first()).toHaveText('Paused', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(status.first()).toHaveText('Active', { timeout: 60_000 });

  await page
    .getByRole('navigation', { name: 'Project' })
    .getByRole('link', { name: 'Settings' })
    .click();
  await page.getByRole('button', { name: 'Delete project' }).click();
  const confirm = page.getByRole('alertdialog', { name: `Delete ${name}?` });
  await confirm.getByLabel(`Type ${name} to confirm`).fill(name);
  await confirm.getByRole('button', { name: 'Delete project' }).click();
  await expect(page).toHaveURL(new RegExp(`${orgPath}/projects$`));
  await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveCount(0, {
    timeout: 60_000,
  });
  await context.close();
});
