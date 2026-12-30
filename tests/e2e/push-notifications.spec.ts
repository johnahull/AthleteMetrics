import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';
import { createWorld, type World } from './helpers/world';

/** Notification settings. Sending a push needs a browser subscription, so it is not covered here. */
test.describe('Notification settings', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Notifications', { measurements: false }); });
  test.afterAll(async () => { await world?.remove(); });

  test('an athlete sees the settings and saves quiet hours', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await page.goto('/notification-settings');
    await expect(page.getByRole('heading', { name: 'Notification Settings' })).toBeVisible();
    await expect(page.getByLabel('Form reviews (email)')).toBeVisible();

    const quietHours = page.getByRole('switch', { name: 'Enable Quiet Hours' });
    await expect(quietHours).not.toBeChecked();
    await quietHours.click();
    await expect(page.getByLabel('Start Time')).toHaveValue('22:00');
    await expect(page.getByLabel('End Time')).toHaveValue('07:00');

    await page.reload();
    await expect(quietHours).toBeChecked();
  });

  test('a site admin sees the site-wide switch', async ({ page }) => {
    await loginAs(page, 'site_admin');
    await page.goto('/admin');
    await expect(page.getByRole('switch', { name: 'Enable Push Notifications' })).toBeVisible();
  });
});
