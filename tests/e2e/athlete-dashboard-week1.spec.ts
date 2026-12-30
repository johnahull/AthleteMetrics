import { test, expect } from '@playwright/test';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/** The athlete's own dashboard: hero, last session, 4-week recap, metric cards and "Set as goal". */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Athlete dashboard');
  const { id } = world.users.athlete;
  const sql = connect();
  try {
    // A clear personal record: more than the test's noise better than the earlier days
    await sql`
      INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id)
      VALUES (${id}, ${id}, ${id}, true, CURRENT_DATE - 2, 30, 'FLY10_TIME', 1.0, 's', ${world.org.id})`;
  } finally {
    await sql.end();
  }
});

test.afterAll(() => world?.remove());

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'athlete');
});

test('hero, last session, recap and metric cards show the athlete\'s results', async ({ page }) => {
  await page.goto('/my-dashboard');

  await expect(page.getByTestId('welcome-message')).toContainText('Welcome back, Ada');
  await expect(page.getByTestId('streak-tracker')).toContainText(/\d+ measurements? this month/);
  await expect(page.getByTestId('last-activity')).toContainText('Last measured:');
  await expect(page.getByTestId('last-session-summary')).toContainText(/\d+ tests?\./);
  await expect(page.getByRole('heading', { name: 'Last 4 weeks' })).toBeVisible();

  // One group per category, speed before power
  await expect(page.locator('[data-testid^="metric-group-"] > h2')).toHaveCount(2);
  const cards = page.getByTestId('metric-progress-card');
  await expect(cards).toHaveCount(2);
  const fly = page.getByTestId('metric-group-speed').getByTestId('metric-progress-card');
  await expect(fly.getByTestId('current-value')).toContainText(/^1(\.0+)? ?s/);
  await expect(fly.getByTestId('pr-value')).toContainText(/1(\.0+)? ?s/);
  await expect(fly.getByTestId('new-pr-badge')).toContainText(/new pr/i);
  await expect(fly.getByTestId('trend-badge')).toContainText('Better than last test');

  // The last session comes above the cards
  const session = await page.getByTestId('last-session-card').boundingBox();
  const card = await cards.first().boundingBox();
  expect(session!.y).toBeLessThan(card!.y);
});

test('Set as goal opens the goal wizard prefilled with the next tier', async ({ page }) => {
  // CI has no tier benchmarks, and a site benchmark would change every other spec's pages
  await page.route('**/api/analytics/benchmark-tiers?*', (route) => route.fulfill({
    json: {
      comparisons: {
        VERTICAL_JUMP: {
          comparison: { tierName: 'Silver', nextTierName: 'Gold', distanceToNextTier: 6, isBestTier: false },
          nextTierBoundary: 36, bestValue: 30, bestDate: new Date().toISOString().slice(0, 10), averageComparison: null,
        },
      },
    },
  }));
  await page.goto('/my-dashboard');

  const card = page.getByTestId('metric-group-power').getByTestId('metric-progress-card');
  await expect(card.getByTestId('standing-line')).toContainText('Based on your best result');
  await expect(card.getByTestId('standing-line')).toContainText('Silver, 6 in to Gold');

  await card.getByRole('link', { name: 'Set as goal' }).click();
  await expect(page).toHaveURL(/\/my-goals\?metric=VERTICAL_JUMP&target=36/);
  const dialog = page.getByRole('dialog').first();
  await expect(dialog.getByText('Step 3 of 3')).toBeVisible();
  await expect(dialog.getByLabel('Target Value')).toHaveValue('36');
});

test('fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/my-dashboard');

  await expect(page.getByTestId('athlete-home-hero')).toBeVisible();
  await expect(page.getByTestId('metric-progress-card').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});
