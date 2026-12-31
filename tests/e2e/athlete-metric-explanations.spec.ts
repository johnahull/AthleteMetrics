import { test, expect } from '@playwright/test';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/**
 * The metric explanations an athlete sees: human titles instead of metric codes, with an explanation, on their
 * dashboard, peer comparison and measurements pages.
 */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Explanations', { athletes: 3 });
  // Peer percentiles need at least 10 athletes with a result
  const sql = connect();
  try {
    for (let i = 0; i < 10; i++) {
      const [peer] = await sql<Array<{ id: string }>>`
        INSERT INTO users (username, password, first_name, last_name, full_name, birth_date, gender)
        VALUES (${`e2e_peer${i}_${world.tag}`}, 'no-sign-in', 'Peer', ${`${i} ${world.tag}`}, ${`Peer ${i} ${world.tag}`}, '1995-01-01', 'Female')
        RETURNING id`;
      await sql`INSERT INTO user_organizations (user_id, organization_id, role) VALUES (${peer.id}, ${world.org.id}, 'athlete')`;
      await sql`
        INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id)
        VALUES (${peer.id}, ${world.users.coach.id}, ${world.users.coach.id}, true, CURRENT_DATE - 3, 30, 'FLY10_TIME', ${1.2 + i / 100}, 's', ${world.org.id})`;
    }
  } finally {
    await sql.end();
  }
});
test.afterAll(async () => { await world?.remove(); });
test.beforeEach(async ({ page }) => { await world.signIn(page, 'athlete'); });

const RAW_CODE = /FLY10_TIME|VERTICAL_JUMP/;

test('dashboard cards explain each metric, with more behind "What is this?"', async ({ page }) => {
  await page.goto('/my-dashboard');
  const cards = page.getByTestId('metric-progress-card');
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  await expect(cards.filter({ hasText: RAW_CODE })).toHaveCount(0);
  await expect(page.getByTestId('athlete-metric-short-description').first()).toBeVisible();

  const trigger = page.getByTestId('athlete-metric-learn-more').first();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const panel = page.getByTestId('athlete-metric-panel').first();
  await expect(panel).toContainText(/What it measures/i);
  await expect(panel).toContainText(/Why it matters/i);
});

test('peer comparison names metrics, not codes', async ({ page }) => {
  await page.goto('/my-peer-comparison');
  await expect(page.getByText('10-Yard Fly', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Vertical Jump', { exact: true })).toBeVisible();
  await expect(page.getByText(RAW_CODE)).toHaveCount(0);
});

test('measurements explain a metric only when filtered to it, without a glossary', async ({ page }) => {
  await page.goto('/my-measurements');
  const filter = page.getByRole('combobox', { name: /Filter by metric/i });
  await expect(filter).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('metric-explanation-header')).toHaveCount(0);
  await expect(page.getByTestId('report-metrics-glossary')).toHaveCount(0);
  await filter.click();
  await page.getByRole('option').filter({ hasNotText: /^all/i }).first().click();
  await expect(page.getByTestId('metric-explanation-header')).toBeVisible();
});
