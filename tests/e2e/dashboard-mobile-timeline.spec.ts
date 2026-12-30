import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';

/** Recent measurements are a timeline on a phone and a table on a desktop. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Dashboard mobile');
});

test.afterAll(() => world?.remove());

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('recent measurements are a timeline and the page does not scroll sideways', async ({ page }) => {
    await page.goto('/dashboard');

    const item = page.getByTestId('measurements-timeline').getByTestId('measurement-item').first();
    await expect(item.getByTestId('measurement-athlete')).toContainText(world.tag);
    await expect(item.getByTestId('measurement-metric')).toContainText(/10-Yard Fly|Vertical Jump/);
    await expect(item.getByTestId('measurement-value')).toContainText(/\d/);
    await expect(page.getByTestId('recent-measurements-card').getByRole('table')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.body.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('recent measurements are a table', async ({ page }) => {
    await page.goto('/dashboard');

    await expect(page.getByTestId('recent-measurements-card').getByRole('table')).toContainText(world.athletes[0].name);
    await expect(page.getByTestId('measurements-timeline')).toHaveCount(0);
  });
});
