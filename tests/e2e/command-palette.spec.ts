import { test, expect, type Page } from '@playwright/test';
import { createWorld, type World } from './helpers/world';

/** Global command palette (Ctrl/Cmd+K). The recent-items limit and the search ranking have unit and integration tests. */
const input = (page: Page) => page.getByPlaceholder(/search athletes, teams/i);
const option = (page: Page, name: string | RegExp) => page.getByRole('dialog').getByRole('option', { name });

async function open(page: Page, query = '') {
  // The key listener exists once the shell is on the page
  await expect(page.getByTestId('mobile-menu-button')).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(input(page)).toBeFocused();
  if (query) await input(page).fill(query);
}

test.describe('Command palette', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Palette'); });
  test.afterAll(async () => { await world?.remove(); });

  test('opens with Ctrl+K and Cmd+K, closes with Escape and a click outside', async ({ page }) => {
    await world.signIn(page, 'coach');
    await page.goto('/dashboard');
    await open(page);
    await page.keyboard.press('Escape');
    await expect(input(page)).toBeHidden();

    await page.keyboard.press('Meta+k');
    await expect(input(page)).toBeFocused();
    await page.mouse.click(10, 10);
    await expect(input(page)).toBeHidden();
  });

  test('finds an athlete, opens the profile with Enter and lists the athlete as recent', async ({ page }) => {
    const { id, name } = world.athletes[1];
    await world.signIn(page, 'coach');
    await page.goto('/dashboard');
    await open(page, name);
    await expect(page.locator('[data-type="athlete"]').filter({ hasText: name })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/athletes/${id}$`));

    await open(page);
    await page.locator('[data-recent-item]').filter({ hasText: name }).click();
    await expect(page).toHaveURL(new RegExp(`/athletes/${id}$`));
  });

  test('a team result shows the athletes of that team', async ({ page }) => {
    await world.signIn(page, 'coach');
    await page.goto('/dashboard');
    await open(page, world.team.name);
    await page.locator('[data-type="team"]').filter({ hasText: world.team.name }).click();
    await expect(page).toHaveURL(new RegExp(`/athletes\\?teamId=${world.team.id}$`));
    await expect(page.getByTestId(`button-view-athlete-${world.athletes[1].id}`)).toBeVisible();
  });

  test('says when nothing is found', async ({ page }) => {
    await world.signIn(page, 'coach');
    await page.goto('/dashboard');
    await open(page, 'xyzabc123nonexistent');
    await expect(page.getByText('No results found for "xyzabc123nonexistent"')).toBeVisible();
  });

  test('every quick action opens its page or form', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await page.goto('/dashboard');
    const run = async (name: string) => {
      await open(page, name);
      await option(page, name).click();
      await expect(input(page)).toBeHidden();
    };

    await run('Add Athlete');
    await expect(page.getByTestId('input-athlete-firstname')).toBeVisible();
    await page.keyboard.press('Escape');

    await run('Add Team');
    await expect(page.getByRole('dialog', { name: /team/i })).toBeVisible();
    await page.keyboard.press('Escape');

    await run('Import CSV');
    await expect(page.getByRole('tab', { name: /import/i }).first()).toHaveAttribute('data-state', 'active');

    await run('Add Measurement');
    await expect(page).toHaveURL(/\/data-entry$/);

    await run('View Analytics');
    await expect(page).toHaveURL(/\/coach-analytics$/);

    await run('Settings');
    await expect(page).toHaveURL(new RegExp(`/organizations/${world.org.id}/settings/admin`));
  });

  test('offers only the actions the role allows', async ({ page }) => {
    await world.signIn(page, 'coach');
    await page.goto('/dashboard');
    await open(page);
    await expect(option(page, 'Add Measurement')).toBeVisible();
    await expect(option(page, 'Settings')).toHaveCount(0);

    await page.context().clearCookies();
    await world.signIn(page, 'athlete');
    await page.goto('/my-dashboard');
    await open(page);
    await expect(option(page, 'Add Athlete')).toHaveCount(0);
    await expect(option(page, 'Settings')).toHaveCount(0);
  });
});
