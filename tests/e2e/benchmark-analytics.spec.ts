import { test, expect } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** Coach analytics offers the organization's enabled benchmarks as lines on the chart. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Benchmark lines', { athletes: 3 });
  const sql = connect();
  try {
    await sql`UPDATE organizations SET allow_custom_benchmarks = true, benchmarks_enabled = true WHERE id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(() => world?.remove());

test('a coach picks and clears a benchmark line', async ({ page }) => {
  const name = `Fly line ${world.tag}`;
  await world.signIn(page, 'org_admin');
  const base = `/api/organizations/${world.org.id}/benchmarks`;
  const created = await api<{ id: string }>(page, 'post', `${base}/custom`, {
    metricCode: 'FLY10_TIME', name, benchmarkValue: 1.15, comparisonOperator: 'lte',
  });
  await api(page, 'post', `${base}/${created.id}/enable`, { benchmarkType: 'custom' });

  await page.context().clearCookies();
  await world.signIn(page, 'coach');
  await page.goto('/coach-analytics');
  await page.getByRole('tab', { name: 'Multi-Athlete' }).click();

  const line = page.getByRole('checkbox', { name: new RegExp(name) });
  await expect(line).not.toBeChecked();
  await line.click();
  await expect(line).toBeChecked();
  await expect(page.getByText(/Benchmarks for .*\(1 of 1 selected\)/)).toBeVisible();
  await line.click();
  await expect(page.getByText(/Benchmarks for .*\(0 of 1 selected\)/)).toBeVisible();
});
