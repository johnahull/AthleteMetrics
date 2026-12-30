import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { createWorld } from './helpers/world';
import { connect } from './helpers/organization';

/**
 * The site-wide sports catalogue. Sports are global, so this spec only touches one of its own.
 * API rules (duplicates, system defaults, usage) are in tests/integration/sports-management.test.ts.
 */

const CODE = `E2E_${Date.now().toString(36).toUpperCase()}`;
const NAME = `Sport ${CODE}`;

test.describe('Sports management', () => {
  test.afterAll(async () => {
    const sql = connect();
    try {
      await sql`DELETE FROM site_sports WHERE code = ${CODE}`;
    } finally {
      await sql.end();
    }
  });

  test('site admin creates a sport with a position, renames, disables and deletes it', async ({ page }) => {
    await loginAsDefaultUser(page);
    await page.goto('/sports');
    await expect(page.getByRole('heading', { name: 'Sports Management' })).toBeVisible();

    await page.getByTestId('add-sport-button').click();
    const dialog = page.getByRole('dialog');
    await page.getByTestId('save-sport-button').click();
    await expect(dialog.getByText(/required/i).first()).toBeVisible();
    await page.getByTestId('sport-code-input').fill(CODE);
    await page.getByTestId('sport-name-input').fill(NAME);
    await page.getByTestId('save-sport-button').click();
    await expect(dialog).toBeHidden();

    const row = page.getByTestId(`sport-row-${CODE}`);
    await expect(row).toContainText('Active');

    // The same code is refused
    await page.getByTestId('add-sport-button').click();
    await page.getByTestId('sport-code-input').fill(CODE);
    await page.getByTestId('sport-name-input').fill('Copy');
    await page.getByTestId('save-sport-button').click();
    await expect(page.getByText('Create failed', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await row.getByRole('button', { name: new RegExp(NAME) }).click();
    await page.getByTestId(`add-position-${CODE}`).click();
    await page.getByTestId('position-code-input').fill('KEEPER');
    await page.getByTestId('position-name-input').fill('Keeper');
    await page.getByTestId('save-position-button').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('position-row-KEEPER')).toContainText('Keeper');

    await page.getByTestId(`edit-sport-${CODE}`).click();
    await expect(page.getByTestId('sport-code-input')).toBeDisabled();
    await page.getByTestId('sport-name-input').fill(`${NAME} renamed`);
    await page.getByTestId('save-sport-button').click();
    // Wait for the dialog to leave: a click made while it closes can be lost
    await expect(dialog).toBeHidden();
    await expect(row).toContainText(`${NAME} renamed`);

    await page.getByTestId(`toggle-sport-${CODE}`).click();
    await page.getByTestId('confirm-toggle').click();
    await expect(row.getByText('Inactive')).toBeVisible();

    await page.getByTestId(`delete-sport-${CODE}`).click();
    await page.getByTestId('confirm-delete').click();
    await expect(row).toHaveCount(0);
  });

  test('an organization admin is refused', async ({ page }) => {
    const world = await createWorld('Sports Access', { athletes: 1, measurements: false });
    try {
      await world.signIn(page, 'org_admin');
      await page.goto('/sports');
      await expect(page.getByText('Only site administrators can manage sports.')).toBeVisible();
      await expect(page.getByTestId('add-sport-button')).toHaveCount(0);
      await expect(page.getByTestId('sports-menu-item')).toHaveCount(0);
    } finally {
      await world.remove();
    }
  });
});
