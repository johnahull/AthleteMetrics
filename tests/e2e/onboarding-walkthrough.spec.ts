import { test, expect, type Page } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';

/** The onboarding tour: starts by itself once, can be skipped, and can be replayed from the profile. */
const skip = (page: Page) => page.getByRole('button', { name: 'Skip Tour' });

test.describe('Onboarding tour', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Onboarding', { measurements: false }); });
  test.afterAll(async () => { await world?.remove(); });

  test('starts by itself for a new user and stays away once skipped', async ({ page }) => {
    await world.signIn(page, 'coach');
    await api(page, 'put', '/api/profile/onboarding-status', { completed: false });
    await page.goto('/dashboard');
    await expect(skip(page)).toBeVisible();

    const saved = page.waitForResponse((r) => r.url().includes('/onboarding-status') && r.request().method() === 'PUT');
    await skip(page).click();
    expect((await saved).ok()).toBeTruthy();
    await expect(skip(page)).toBeHidden();
    expect(await api(page, 'get', '/api/profile/onboarding-status')).toMatchObject({ hasCompletedOnboarding: true });
  });

  test('an athlete replays it from the profile and walks through it', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await page.goto('/my-profile');
    // Every step points at a sidebar link of the athlete
    for (const target of ['my-profile', 'my-dashboard', 'my-measurements', 'peer-comparison', 'my-goals', 'join-organization']) {
      await expect(page.locator(`[data-tour="${target}"]`), target).toBeVisible();
    }
    await page.getByRole('button', { name: 'Replay Onboarding Tour' }).click();
    await expect(page.getByText('Welcome! This is your personal profile')).toBeVisible();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByText('View your performance dashboard')).toBeVisible();
    await skip(page).click();
    await expect(skip(page)).toBeHidden();
  });

  test('the status route refuses a value that is not a boolean', async ({ page }) => {
    await world.signIn(page, 'athlete');
    const response = await page.request.put('/api/profile/onboarding-status', { data: { completed: 'not-a-boolean' } });
    expect(response.status()).toBe(400);
  });
});
