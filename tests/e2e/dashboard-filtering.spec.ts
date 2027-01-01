import { test, expect, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/** Dashboard scope (organization / team / athlete) and timeframe filters, and their URL state. */

let world: World;
let teamB: { id: string; name: string };

test.beforeAll(async () => {
  world = await createWorld('Dashboard filters');
  const [ada, bea] = world.athletes;
  const sql = connect();
  try {
    [teamB] = await sql<Array<{ id: string; name: string }>>`
      INSERT INTO teams (organization_id, name, level) VALUES (${world.org.id}, ${`Second ${world.tag}`}, 'HS') RETURNING id, name`;
    await sql`INSERT INTO user_teams (user_id, team_id) VALUES (${bea.id}, ${teamB.id})`;
    // Better than every recent result, but only inside the 90 day window
    await sql`
      INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id)
      VALUES (${bea.id}, ${ada.id}, ${ada.id}, true, CURRENT_DATE - 60, 30, 'FLY10_TIME', 0.99, 's', ${world.org.id})`;
  } finally {
    await sql.end();
  }
});

test.afterAll(() => world?.remove());

const bestFly = (page: Page) => page.getByTestId('stat-best-fly10_time');
const bestFlyName = (page: Page) => page.getByTestId('stat-best-fly10_time-athlete');
const scope = (page: Page) => page.getByTestId('dashboard-scope-selector');
const timeframe = (page: Page) => page.getByTestId('dashboard-timeframe-selector');

async function choose(page: Page, option: string | RegExp) {
  await scope(page).click();
  await page.getByRole('option', { name: option }).click();
}

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

test('a coach narrows the dashboard to a team, then an athlete, and back', async ({ page }) => {
  const [ada, bea] = world.athletes;
  await page.goto('/dashboard');
  await expect(scope(page)).toContainText(world.org.name);
  await expect(timeframe(page)).toContainText('Last 30 Days');
  await expect(bestFlyName(page)).toContainText(ada.name);

  await choose(page, teamB.name);
  await expect(page).toHaveURL(new RegExp(`view=team&teamId=${teamB.id}`));
  await expect(bestFlyName(page)).toContainText(bea.name);
  await expect(bestFly(page)).toHaveText(/^1\.12 /);

  await choose(page, bea.name);
  await expect(page).toHaveURL(new RegExp(`view=athlete&teamId=${teamB.id}&athleteId=${bea.id}`));
  await expect(page.getByTestId('metric-progress-card').first()).toBeVisible();
  await expect(bestFly(page)).toHaveCount(0);

  await choose(page, /All Teams/);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(bestFlyName(page)).toContainText(ada.name);
});

test('a longer timeframe brings in older results and survives a reload and a scope change', async ({ page }) => {
  const [, bea] = world.athletes;
  await page.goto('/dashboard');
  await expect(bestFly(page)).toHaveText(/^1\.1 /);

  await timeframe(page).click();
  await page.getByRole('button', { name: 'Last 90 Days' }).click();
  await expect(page).toHaveURL(/timeframe=90d/);
  await expect(bestFly(page)).toHaveText(/^0\.99/);
  await expect(bestFlyName(page)).toContainText(bea.name);

  await page.reload();
  await expect(timeframe(page)).toContainText('Last 90 Days');
  await expect(bestFly(page)).toHaveText(/^0\.99/);

  await choose(page, world.team.name);
  await expect(page).toHaveURL(new RegExp(`teamId=${world.team.id}.*timeframe=90d`));
});

test('a bookmarked scope is restored', async ({ page }) => {
  await page.goto(`/dashboard?view=team&teamId=${teamB.id}&timeframe=7d`);
  await expect(scope(page)).toContainText(teamB.name);
  await expect(timeframe(page)).toContainText('Last 7 Days');
  await expect(bestFlyName(page)).toContainText(world.athletes[1].name);
});

test('a custom date range is applied to the URL', async ({ page }) => {
  await page.goto('/dashboard');
  await timeframe(page).click();
  await page.getByRole('button', { name: /Custom Range/ }).click();
  await expect(page.getByText('From', { exact: true })).toBeVisible();
  await expect(page.getByText('To', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply' })).toBeDisabled();

  // Today in both calendars. Early in a month the last "1" is a day of the next month, which is disabled.
  const grids = page.getByRole('grid');
  for (const grid of [grids.first(), grids.last()]) {
    await grid.getByRole('gridcell', { name: String(new Date().getDate()), exact: true, disabled: false }).last().click();
  }
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(/timeframe=custom&startDate=\d{4}-\d{2}-\d{2}&endDate=\d{4}-\d{2}-\d{2}/);
});
