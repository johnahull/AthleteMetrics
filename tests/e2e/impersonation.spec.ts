import { test, expect } from '@playwright/test';
import { loginWithCredentials } from './helpers/auth';
import { createWorld, type World } from './helpers/world';

/** A site admin impersonates an athlete, reloads, and stops from the banner. */

// A sign-in of its own: impersonating changes the session, and the shared admin session serves other specs
test.use({ storageState: { cookies: [], origins: [] } });

const USERNAME = process.env.E2E_SITE_ADMIN_USERNAME || process.env.STAGING_USERNAME;
const PASSWORD = process.env.E2E_SITE_ADMIN_PASSWORD || process.env.STAGING_PASSWORD;

test.describe('Impersonation', () => {
  let world: World;

  test.beforeAll(async () => {
    world = await createWorld('Impersonation', { measurements: false });
  });
  test.afterAll(async () => {
    await world?.remove();
  });

  test('the banner survives a reload and stops the impersonation', async ({ page }) => {
    test.skip(!USERNAME || !PASSWORD, 'site admin credentials are not set');
    await loginWithCredentials(page, USERNAME!, PASSWORD!);

    await page.goto('/user-management');
    await page.getByRole('heading', { name: world.org.name }).click();
    await page.getByTestId(`user-impersonate-${world.users.athlete.id}`).click();
    await page.getByRole('button', { name: 'Impersonate', exact: true }).click();

    const stop = page.getByTestId('stop-impersonation-button');
    await expect(stop).toBeVisible();

    await page.goto('/my-dashboard');
    await page.reload();
    await expect(stop).toBeVisible();
    await expect(page.getByText(world.users.athlete.name).first()).toBeVisible();

    await page.setViewportSize({ width: 375, height: 667 });
    await expect(stop).toBeInViewport({ ratio: 1 });

    await stop.click();
    await expect(stop).toBeHidden();
    const me = await (await page.request.get('/api/auth/me')).json();
    expect(me.user.isSiteAdmin).toBe(true);
  });
});
