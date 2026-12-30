import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { createOwnOrganization, deactivateOrganization } from './helpers/organization';

/**
 * Organization settings page (site admin). The refusal for an org admin is in permissions.spec.ts.
 * Few saves on purpose: the API limits organization updates for each IP, and the whole suite shares one.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const nameInput = (page: Page) => page.getByPlaceholder(/organization name/i);
const toggle = (page: Page, name: string) => page.getByRole('switch', { name });

test.describe('Organization settings', () => {
  let org: { id: string; name: string };

  // An organization of its own: the test renames it and switches it off
  test.beforeEach(async ({ page }) => {
    org = await createOwnOrganization(`Settings ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    await loginAsDefaultUser(page);
    await page.goto(`${BASE_URL}/organizations/${org.id}/settings`);
    await expect(nameInput(page)).toHaveValue(org.name);
  });
  test.afterEach(async () => {
    if (org) await deactivateOrganization(org.id);
  });

  test('saves the texts, feature switches and status', async ({ page }) => {
    const benchmarks = toggle(page, 'Benchmarks Feature');
    const custom = toggle(page, 'Custom Benchmarks');
    const newName = `${org.name} renamed`;

    // Custom benchmarks need the benchmarks feature
    if (await benchmarks.isChecked()) await benchmarks.click();
    await expect(custom).toBeDisabled();
    await benchmarks.click();
    await expect(custom).toBeEnabled();
    const customBefore = await custom.isChecked();
    await custom.click();
    await nameInput(page).fill(newName);
    await page.getByPlaceholder(/organization description/i).fill('A description');
    await page.getByPlaceholder(/enter location/i).fill('A location');
    await toggle(page, 'Active Status').click();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Settings updated').first()).toBeVisible();

    await page.reload();
    await expect(nameInput(page)).toHaveValue(newName);
    await expect(page.getByPlaceholder(/organization description/i)).toHaveValue('A description');
    await expect(page.getByPlaceholder(/enter location/i)).toHaveValue('A location');
    await expect(benchmarks).toBeChecked();
    await expect(custom).toBeChecked({ checked: !customBefore });
    await expect(toggle(page, 'Active Status')).not.toBeChecked();

    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('No changes', { exact: true }).first()).toBeVisible();
  });

  test('Cancel goes back to the organization', async ({ page }) => {
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(new RegExp(`/organizations/${org.id}$`));
  });
});
