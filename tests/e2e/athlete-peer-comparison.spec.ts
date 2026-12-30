import { test, expect } from '@playwright/test';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/** An athlete's peer comparison: percentiles of an anonymous pool, filters, and the preference that hides it. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Peer comparison', { athletes: 2 });
  const sql = connect();
  try {
    // A percentile needs 10 athletes in the pool: 9 slower teammates for the team scope
    for (let i = 0; i < 9; i++) {
      const [user] = await sql<Array<{ id: string }>>`
        INSERT INTO users (username, password, first_name, last_name, full_name, birth_date, gender)
        VALUES (${`peer${i}_${world.tag}`}, 'x', ${`Peer${i}`}, ${`P${world.tag}`}, ${`Peer${i} P${world.tag}`}, '1995-01-01', 'Female')
        RETURNING id`;
      await sql`INSERT INTO user_organizations (user_id, organization_id, role) VALUES (${user.id}, ${world.org.id}, 'athlete')`;
      await sql`INSERT INTO user_teams (user_id, team_id) VALUES (${user.id}, ${world.team.id})`;
      await sql`
        INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id, team_id)
        VALUES (${user.id}, ${user.id}, ${user.id}, true, CURRENT_DATE - 5, 30, 'FLY10_TIME', ${1.2 + i / 100}, 's', ${world.org.id}, ${world.team.id})`;
    }
  } finally {
    await sql.end();
  }
});

test.afterAll(() => world?.remove());

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'athlete');
});

test('shows percentiles against the team, without naming anyone', async ({ page }) => {
  await page.goto('/my-peer-comparison');
  await expect(page.getByRole('heading', { name: 'Peer Comparison' })).toBeVisible();

  await page.getByRole('tab', { name: 'My Team(s)' }).click();
  await page.getByRole('checkbox', { name: world.team.name }).click();

  // 11 athletes have a sprint time, only 2 a jump
  await expect(page.getByText('vs 11 athletes')).toBeVisible();
  await expect(page.getByText('TOP 10%')).toBeVisible();
  await expect(page.getByText('Not enough peers for comparison')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/Peer\d|Bea /);

  await page.getByRole('button', { name: 'Show Distribution' }).click();
  await expect(page.getByRole('button', { name: 'Hide Distribution' })).toBeVisible();
});

test('filters the pool by age and clears the filter', async ({ page }) => {
  await page.goto('/my-peer-comparison');
  await expect(page.getByText('TOP 10%').or(page.getByText(/vs [\d,]+ athletes/)).first()).toBeVisible();

  // Nobody is this old: typed key by key, as the inputs must keep focus
  await page.getByTestId('input-age-min').pressSequentially('98');
  await page.getByTestId('input-age-max').fill('99');
  await expect(page.getByTestId('active-filters')).toContainText('Age 98-99');
  await expect(page.getByText(/vs [\d,]+ athletes/)).toHaveCount(0);

  await page.getByTestId('button-clear-filters').click();
  await expect(page.getByTestId('active-filters')).toHaveCount(0);
  await expect(page.getByText(/vs [\d,]+ athletes/).first()).toBeVisible();
});

test('the dashboard card sums it up', async ({ page }) => {
  await page.goto('/my-dashboard');
  await expect(page.getByText('How You Compare')).toBeVisible();
  await expect(page.getByText(/Compared to [\d,]+ similar athletes/)).toBeVisible();
});

test('an athlete who hid comparisons is told so', async ({ page }) => {
  const sql = connect();
  const show = (value: boolean) => sql`UPDATE users SET show_peer_comparisons = ${value} WHERE id = ${world.users.athlete.id}`;
  try {
    await show(false);
    await page.goto('/my-peer-comparison');
    await expect(page.getByRole('heading', { name: 'Peer Comparisons Hidden' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to Profile Settings' })).toBeVisible();
  } finally {
    await show(true);
    await sql.end();
  }
});
