import { test, expect, type Page } from '@playwright/test';
import { createWorld, type World } from './helpers/world';

/** A coach adds, edits, finds, opens and deletes athletes. */
const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

test.describe('Athlete CRUD', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Athletes', { measurements: false }); });
  test.afterAll(async () => { await world?.remove(); });

  test.beforeEach(async ({ page }) => {
    // Every delete asks with window.confirm
    page.on('dialog', (dialog) => dialog.accept());
    await world.signIn(page, 'coach');
    await page.goto('/athletes');
  });

  async function add(page: Page, firstName: string) {
    await page.getByTestId('add-athlete-button').click();
    await page.getByTestId('input-athlete-firstname').fill(firstName);
    await page.getByTestId('input-athlete-lastname').fill('Crud');
    await page.getByTestId('input-athlete-birthdate').fill('2005-01-15');
    await page.getByTestId('button-add-email').click();
    await page.getByTestId('input-email-0').fill(`${firstName.toLowerCase()}_${world.tag}@example.com`);
    await page.getByTestId('submit-athlete').click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(row(page, `${firstName} Crud`)).toBeVisible();
  }

  test('adds, edits, opens and deletes an athlete', async ({ page }) => {
    await add(page, 'Nadia');

    await row(page, 'Nadia Crud').getByTestId('edit-athlete').click();
    await page.getByTestId('input-athlete-school').fill('Updated High School');
    await page.getByTestId('submit-athlete').click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await row(page, 'Nadia Crud').getByTestId('edit-athlete').click();
    await expect(page.getByTestId('input-athlete-school')).toHaveValue('Updated High School');
    await page.keyboard.press('Escape');

    await row(page, 'Nadia Crud').locator('[data-testid^="button-view-athlete-"]').click();
    await expect(page).toHaveURL(/\/athletes\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: 'Nadia Crud' }).first()).toBeVisible();

    await page.goto('/athletes');
    await row(page, 'Nadia Crud').getByTestId('delete-athlete').click();
    await expect(row(page, 'Nadia Crud')).toHaveCount(0);
  });

  test('shows what is wrong with the form and saves nothing', async ({ page }) => {
    await page.getByTestId('add-athlete-button').click();
    const dialog = page.getByRole('dialog');
    await page.getByTestId('submit-athlete').click();
    await expect(dialog.getByText(/required/i).first()).toBeVisible();

    await page.getByTestId('input-athlete-firstname').fill('Wrong');
    await page.getByTestId('input-athlete-lastname').fill('Email');
    await page.getByTestId('input-athlete-birthdate').fill('2005-01-15');
    await page.getByTestId('button-add-email').click();
    await page.getByTestId('input-email-0').fill('not-an-email@x');
    await page.getByTestId('submit-athlete').click();
    await expect(dialog.getByText(/invalid email/i)).toBeVisible();
    await expect(dialog).toBeVisible();
  });

  test('searches by name and deletes several at once', async ({ page }) => {
    await add(page, 'Paula');
    await add(page, 'Petra');
    await page.getByTestId('athlete-search').fill('Paula');
    await expect(row(page, 'Petra Crud')).toHaveCount(0);
    await expect(row(page, 'Paula Crud')).toBeVisible();
    await page.getByTestId('athlete-search').fill('');

    for (const name of ['Paula Crud', 'Petra Crud']) {
      await row(page, name).locator('[data-testid^="checkbox-athlete-"]').click();
    }
    await page.getByTestId('bulk-delete-button').click();
    await expect(row(page, 'Paula Crud')).toHaveCount(0);
    await expect(row(page, 'Petra Crud')).toHaveCount(0);
    await expect(row(page, world.athletes[1].name)).toBeVisible();
  });
});
