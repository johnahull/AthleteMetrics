import { test, expect, type Page } from '@playwright/test';
import { createWorld, type World } from './helpers/world';

/** Global keyboard shortcuts: Ctrl/Cmd+M opens the measurement form, ? opens the help, Escape closes both. */
const measurementDialog = (page: Page) => page.getByRole('dialog', { name: 'Quick Add Measurement' });
const helpDialog = (page: Page) => page.getByRole('dialog', { name: 'Keyboard Shortcuts' });

test.describe('Keyboard shortcuts', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Shortcuts', { measurements: false }); });
  test.afterAll(async () => { await world?.remove(); });

  test('a coach opens and closes the measurement form and the help', async ({ page }) => {
    await world.signIn(page, 'coach');
    await page.goto('/dashboard');
    await expect(page.getByTestId('mobile-menu-button')).toBeVisible();

    for (const keys of ['Control+m', 'Meta+m', 'Control+Shift+M']) {
      await page.keyboard.press(keys);
      await expect(measurementDialog(page), keys).toBeVisible();
      await expect(page.getByTestId('metric-select')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(measurementDialog(page)).toBeHidden();
    }

    await page.keyboard.press('Shift+?');
    await expect(helpDialog(page)).toContainText('Quick add measurement');
    await expect(helpDialog(page)).toContainText('Close modals');
    await page.keyboard.press('Escape');
    await expect(helpDialog(page)).toBeHidden();
  });

  test('typing in a field does not trigger them', async ({ page }) => {
    await world.signIn(page, 'coach');
    await page.goto('/athletes');
    const search = page.getByTestId('athlete-search');
    await search.focus();
    await page.keyboard.press('Control+m');
    await page.keyboard.press('Shift+?');
    await expect(search).toHaveValue('?');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('an athlete gets the help without the measurement shortcut', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await page.goto('/my-dashboard');
    await expect(page.getByTestId('mobile-menu-button')).toBeVisible();
    await page.keyboard.press('Control+m');
    await page.keyboard.press('Shift+?');
    await expect(helpDialog(page)).toContainText('Close modals');
    await expect(helpDialog(page)).not.toContainText('Quick add measurement');
    await expect(measurementDialog(page)).toHaveCount(0);
  });
});
