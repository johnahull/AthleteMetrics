import { test, expect } from '@playwright/test';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/** The dashboard's "best" cards follow the organization's enabled metrics and show labels, never metric codes. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Dashboard metrics');
  const sql = connect();
  try {
    await sql`
      UPDATE organization_metrics SET is_enabled = (metric_code IN ('FLY10_TIME', 'VERTICAL_JUMP', 'T_TEST'))
      WHERE organization_id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(() => world?.remove());

test('one card per enabled metric, with the best athlete or no data', async ({ page }) => {
  await world.signIn(page, 'org_admin');
  await page.goto('/dashboard');

  const best = world.athletes[0].name;
  await expect(page.getByTestId('stat-best-fly10_time')).toHaveText(/^1\.1 /);
  await expect(page.getByTestId('stat-best-fly10_time-athlete')).toContainText(best);
  await expect(page.getByTestId('stat-best-vertical_jump')).toHaveText(/^30/);
  await expect(page.getByTestId('stat-best-vertical_jump-athlete')).toContainText(best);
  await expect(page.getByTestId('stat-best-t_test')).toHaveText('N/A');
  await expect(page.getByTestId('stat-best-t_test-athlete')).toHaveText('No data');
  // value and athlete name of each of the three cards
  await expect(page.locator('[data-testid^="stat-best-"]')).toHaveCount(6);

  const recent = page.getByTestId('recent-measurements-card');
  await expect(recent).toContainText('10-Yard Fly');
  await expect(recent).toContainText('Vertical Jump');
  await expect(page.locator('body')).not.toContainText(/FLY10_TIME|VERTICAL_JUMP|T_TEST/);
});

test('an athlete is sent to their own page, which shows labels too', async ({ page }) => {
  await world.signIn(page, 'athlete');
  await page.goto('/dashboard');
  await expect(page).toHaveURL(new RegExp(`/athletes/${world.users.athlete.id}`));
  await expect(page.getByText('Vertical Jump').first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/FLY10_TIME|VERTICAL_JUMP/);
});
