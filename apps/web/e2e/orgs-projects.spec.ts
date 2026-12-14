import { slugify } from '@pg-pilot/types';
import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from './support/axe';
import { waitForEmailLink } from './support/mailpit';
import { createVerifiedUser } from './support/session';

test('team org: invite, accept, change role, project lifecycle and audit log', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const run = Date.now();
  const orgName = `Acme ${run}`;
  const orgSlug = slugify(orgName);
  const projectName = 'Billing Service';

  // --- Owner creates a team organization from the org switcher ---------------------------
  const ownerContext = await browser.newContext();
  await createVerifiedUser(ownerContext, 'owner');
  const owner = await ownerContext.newPage();
  await owner.goto('/dashboard');
  await expect(owner).toHaveURL(/\/dashboard\/[a-z0-9-]+$/);

  await owner.getByRole('button', { name: /switch organization/ }).click();
  await owner.getByRole('menuitem', { name: 'Create organization' }).click();
  const createOrg = owner.getByRole('dialog', { name: 'Create organization' });
  await createOrg.getByLabel('Name').fill(orgName);
  await expect(createOrg.getByText(`/dashboard/${orgSlug}`)).toBeVisible(); // live slug preview
  await createOrg.getByRole('button', { name: 'Create organization' }).click();
  await expect(owner).toHaveURL(new RegExp(`/dashboard/${orgSlug}$`));

  // --- Owner invites a teammate -------------------------------------------------------------
  const memberContext = await browser.newContext();
  const member = await createVerifiedUser(memberContext, 'member');

  await owner.goto(`/dashboard/${orgSlug}/members`);
  await expect(owner.getByRole('heading', { name: 'Members' })).toBeVisible();
  await owner.getByRole('button', { name: 'Invite member' }).click();
  const invite = owner.getByRole('dialog', { name: 'Invite a member' });
  await invite.getByLabel('Email').fill(member.email);
  await invite.getByRole('button', { name: 'Send invitation' }).click();
  await expect(owner.getByText(`Invitation sent to ${member.email}`)).toBeVisible();
  await owner.getByRole('tab', { name: 'Invitations' }).click();
  await expect(owner.getByText(member.email).first()).toBeVisible();
  await expectNoA11yViolations(owner, 'members page');

  // --- The teammate accepts with the link from Mailpit ---------------------------------------
  const memberPage = await memberContext.newPage();
  await memberPage.goto(await waitForEmailLink(member.email, '/accept-invite'));
  await expect(memberPage.getByRole('heading', { name: `Join ${orgName}` })).toBeVisible();
  await memberPage.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(memberPage).toHaveURL(new RegExp(`/dashboard/${orgSlug}$`));

  // --- Owner changes the teammate's role from Developer to Viewer ----------------------------
  await owner.reload();
  await owner.getByRole('tab', { name: 'Members' }).click();
  await owner.getByRole('combobox', { name: `Role for ${member.name}` }).click();
  await owner.getByRole('option', { name: 'Viewer' }).click();
  await expect(owner.getByText(`${member.name} is now viewer`)).toBeVisible();

  // --- Owner creates a project with the wizard ---------------------------------------------
  await owner.goto(`/dashboard/${orgSlug}/projects`);
  await expect(owner.getByRole('heading', { name: 'Create your first project' })).toBeVisible();
  await owner.getByRole('button', { name: 'New project' }).first().click();
  const wizard = owner.getByRole('dialog', { name: 'New project' });
  await wizard.getByLabel('Project name').fill(projectName);
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('radio', { name: /Dedicated/ }).check();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByText(/Queued, then provisioned/)).toBeVisible(); // summary step
  await wizard.getByRole('button', { name: 'Create project' }).click();
  await expect(owner).toHaveURL(new RegExp(`/dashboard/${orgSlug}/projects/billing-service$`));
  await expect(owner.getByRole('heading', { name: projectName })).toBeVisible();
  await expect(owner.getByText('Active').first()).toBeVisible({ timeout: 120_000 });
  await expectNoA11yViolations(owner, 'project detail');

  await owner.goto(`/dashboard/${orgSlug}/projects`);
  await expect(owner.getByRole('link', { name: new RegExp(projectName) })).toBeVisible();
  await expectNoA11yViolations(owner, 'projects page');

  // --- The VIEWER sees the project but no create button ------------------------------------
  await memberPage.goto(`/dashboard/${orgSlug}/projects`);
  await expect(memberPage.getByRole('link', { name: new RegExp(projectName) })).toBeVisible();
  await expect(memberPage.getByRole('button', { name: 'New project' })).toHaveCount(0);

  // --- Owner deletes the project with a typed confirmation ---------------------------------
  await owner.goto(`/dashboard/${orgSlug}/projects/billing-service/settings`);
  await owner.getByRole('button', { name: 'Delete project' }).click();
  const confirm = owner.getByRole('alertdialog', { name: `Delete ${projectName}?` });
  await confirm.getByLabel(`Type ${projectName} to confirm`).fill(projectName);
  await confirm.getByRole('button', { name: 'Delete project' }).click();
  await expect(owner).toHaveURL(new RegExp(`/dashboard/${orgSlug}/projects$`));
  await expect(owner.getByRole('heading', { name: 'Create your first project' })).toBeVisible({
    timeout: 60_000,
  });

  // --- The audit log shows all of it --------------------------------------------------------
  await owner.goto(`/dashboard/${orgSlug}/audit-log`);
  for (const label of [
    'Created organization',
    'Invited member',
    'Accepted invitation',
    'Changed member role',
    'Created project',
    'Deleted project',
  ]) {
    await expect(owner.getByText(label, { exact: true }).first()).toBeVisible();
  }

  await ownerContext.close();
  await memberContext.close();
});
