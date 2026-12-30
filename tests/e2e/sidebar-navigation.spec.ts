import { test, expect, type Page } from '@playwright/test';
import { loginAs } from './helpers/auth';
import { createWorld, type World } from './helpers/world';

/** Which sidebar links each role gets. */
const link = (page: Page, name: string) => page.locator('aside').getByRole('link', { name, exact: true });
const STAFF_LINKS = ['Dashboard', 'Teams', 'Athletes', 'Data Entry', 'Coach Analytics', 'Measurements', 'Benchmarks'];

test.describe('Sidebar navigation', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Sidebar', { measurements: false }); });
  test.afterAll(async () => { await world?.remove(); });

  test('an org admin gets the staff links and the settings of the organization', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await page.goto('/dashboard');
    for (const name of STAFF_LINKS) await expect(link(page, name), name).toBeVisible();
    await link(page, 'Settings').click();
    await expect(page).toHaveURL(new RegExp(`/organizations/${world.org.id}/settings/admin$`));
    await expect(page.locator('main').getByRole('heading').first()).toBeVisible();
  });

  test('a coach gets the staff links without Settings', async ({ page }) => {
    await world.signIn(page, 'coach');
    await page.goto('/dashboard');
    for (const name of STAFF_LINKS) await expect(link(page, name), name).toBeVisible();
    await expect(link(page, 'Settings')).toHaveCount(0);
  });

  test('a site admin gets the site links, and the organization links inside an organization', async ({ page }) => {
    await loginAs(page, 'site_admin');
    await page.goto('/admin');
    for (const name of ['Organizations', 'User Management', 'Metrics', 'Benchmarks']) {
      await expect(link(page, name), name).toBeVisible();
    }
    await expect(page.locator('aside a[href^="/organizations/"]')).toHaveCount(0);

    await page.goto(`/organizations/${world.org.id}`);
    await expect(link(page, 'Settings')).toHaveAttribute('href', `/organizations/${world.org.id}`);
  });
});
