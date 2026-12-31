import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** Measurements page date range: calendar dates, the first of a month included (it once crashed the page). */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Date filter', { athletes: 3, measurements: false });
  const sql = connect();
  try {
    for (const [i, date] of ['2023-12-31', '2024-01-01', '2024-01-02'].entries()) {
      await sql`
        INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id, team_id)
        VALUES (${world.athletes[i].id}, ${world.users.coach.id}, ${world.users.coach.id}, true, ${date}, 30, 'FLY10_TIME', 1.2, 's', ${world.org.id}, ${world.team.id})`;
    }
  } finally {
    await sql.end();
  }
});

test.afterAll(() => world?.remove());

test('the date range keeps its own end days, and Reset Filters clears it', async ({ page }) => {
  await world.signIn(page, 'coach');
  await page.goto('/publish');
  await page.getByTestId('select-metric').click();
  await page.getByRole('option', { name: /^10-Yard Fly, 20 yd/ }).click();
  const [before, first, second] = world.athletes.map((a) => page.getByRole('cell', { name: new RegExp(`^${a.name}`) }));
  await expect(before).toBeVisible();

  const from = page.getByTestId('input-date-from');
  const to = page.getByTestId('input-date-to');
  const sent = page.waitForRequest((r) => r.url().includes('dateFrom=2024-01-01'));
  await from.fill('2024-01-01');
  await sent;
  await expect(before).toHaveCount(0);
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();

  await to.fill('2024-01-01');
  await expect(second).toHaveCount(0);
  await expect(first).toBeVisible();

  await page.getByTestId('reset-filters-button').click();
  await expect(from).toHaveValue('');
  await expect(to).toHaveValue('');
});
