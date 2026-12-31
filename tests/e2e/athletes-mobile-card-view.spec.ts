import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';

/** The athletes list is a card view below 1024px and a table from there on. */
test.describe('Athletes list by screen size', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Cards'); });
  test.afterAll(async () => { await world?.remove(); });

  for (const [width, height] of [[375, 667], [768, 1024]]) {
    test(`shows cards at ${width}px that lead to the profile`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await world.signIn(page, 'coach');
      await page.goto('/athletes');
      const card = page.getByTestId('athlete-card').filter({ hasText: world.athletes[1].name });
      await expect(card.getByTestId('athlete-info')).toContainText('Age');
      await expect(card).toContainText(world.team.name);
      await expect(page.locator('main table')).toHaveCount(0);
      await expect(page.getByTestId('athlete-search')).toBeVisible();
      expect(await page.evaluate(() => document.body.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

      await card.getByRole('button', { name: 'View Profile' }).click();
      await expect(page).toHaveURL(new RegExp(`/athletes/${world.athletes[1].id}$`));
    });
  }

  test('shows the table at 1280px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await world.signIn(page, 'coach');
    await page.goto('/athletes');
    await expect(page.getByRole('row').filter({ hasText: world.athletes[1].name })).toBeVisible();
    await expect(page.getByTestId('athletes-card-view')).toHaveCount(0);
  });
});
