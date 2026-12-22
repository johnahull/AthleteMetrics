import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * SESSION SCHEDULE SETTINGS E2E Tests (AM-FEAT-038)
 *
 * An admin switches Sessions on in the organization settings, the values survive a reload, and a new waiver version
 * needs the sign-again choice. The original settings are put back at the end. The default E2E user must be an org admin
 * or site admin. Run locally until the E2E suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';

test('an admin saves the session settings and publishes a waiver version', async ({ page }) => {
  await loginAsDefaultUser(page);
  const organizations = await (await page.request.get(`${BASE_URL}/api/my-organizations`)).json().catch(() => []);
  const all = await page.request.get(`${BASE_URL}/api/organizations`);
  const orgId = organizations[0]?.organizationId ?? (all.ok() ? (await all.json())[0]?.id : undefined);
  test.skip(!orgId, 'No organization available for the default E2E user');

  const api = `${BASE_URL}/api/organizations/${orgId}/session-settings`;
  const response = await page.request.get(api);
  test.skip(!response.ok(), 'The default E2E user is not an admin of this organization');
  const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await response.json();

  try {
    await page.request.put(api, { data: { ...original, sessionsEnabled: false, publicPageEnabled: false, timeZone: null } });
    await page.goto(`${BASE_URL}/organizations/${orgId}/settings/admin`);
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
    // Waiver versions only go up, so that one change stays
    await page.request.put(api, { data: { ...original, updatedAt: (await (await page.request.get(api)).json()).updatedAt } });
  }
});
