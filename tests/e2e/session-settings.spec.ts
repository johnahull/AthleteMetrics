import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { createOwnOrganization, deactivateOrganization } from './helpers/organization';

/**
 * SESSION SCHEDULE SETTINGS E2E Tests (AM-FEAT-038)
 *
 * An admin switches Sessions on in the organization settings, the values survive a reload, and a new waiver version
 * needs the sign-again choice. Needs DATABASE_URL of the database the app under test uses. The default E2E user must be a
 * site admin. Run locally until the E2E suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';

test('an admin saves the session settings and publishes a waiver version', async ({ page }) => {
  await loginAsDefaultUser(page);
  const org = await createOwnOrganization(`Speed Club ${Date.now().toString(36)}`);

  const api = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
  const response = await page.request.get(api);
  expect(response.ok(), await response.text()).toBeTruthy();
  const { waiverCurrentVersion } = await response.json();

  try {
    await page.goto(`${BASE_URL}/organizations/${org.id}/settings/admin`);
    const card = page.getByTestId('session-settings-card');
    const sessions = card.getByRole('switch', { name: 'Sessions' });
    await expect(sessions).not.toBeChecked();

    // Sessions needs a time zone
    await sessions.click();
    await card.getByRole('button', { name: 'Save session settings' }).click();
    await expect(card.getByText('Choose a time zone to turn Sessions on')).toBeVisible();

    await card.getByRole('combobox', { name: 'Time zone' }).click();
    await page.getByRole('option', { name: 'Central Time' }).click();
    const slug = `e2e-${Date.now().toString(36)}`;
    await card.getByLabel('Link name').fill(slug);
    await card.getByLabel('Website').fill('https://example.com');
    await card.getByRole('button', { name: 'Save session settings' }).click();
    await expect(page.getByText('Session settings saved', { exact: true }).first()).toBeVisible();

    await page.reload();
    await expect(sessions).toBeChecked();
    await expect(card.getByLabel('Link name')).toHaveValue(slug);
    await expect(card.getByRole('combobox', { name: 'Time zone' })).toContainText('Central Time');

    const next = waiverCurrentVersion + 1;
    await card.getByRole('button', { name: 'Publish new waiver version' }).click();
    const confirm = page.getByRole('dialog').getByRole('button', { name: `Publish version ${next}` });
    await expect(confirm).toBeDisabled();
    await page.getByRole('radio', { name: 'Everyone must sign again' }).click();
    await confirm.click();
    await expect(card.getByText(`Current waiver version: ${next}`)).toBeVisible();
    await expect(card.getByText('Only this version counts as signed.')).toBeVisible();
  } finally {
    await deactivateOrganization(org.id);
  }
});
