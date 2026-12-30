import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { api, createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** Site benchmarks, an organization's own benchmarks, its sets, and how athletes measure up. */

let world: World;
let other: World;

test.beforeAll(async () => {
  world = await createWorld('Benchmarks', { athletes: 2 });
  other = await createWorld('Benchmarks other', { athletes: 1, measurements: false });
  const sql = connect();
  try {
    await sql`UPDATE organizations SET allow_custom_benchmarks = true, benchmarks_enabled = true WHERE id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    await sql`DELETE FROM site_benchmarks WHERE name LIKE ${`%${world.tag}`}`;
  } finally {
    await sql.end();
  }
  await world.remove();
  await other.remove();
});

async function fillBenchmark(page: Page, name: string, value: string) {
  await page.getByRole('combobox', { name: 'Metric *' }).click();
  await page.getByRole('option', { name: /^Vertical Jump/ }).click();
  await page.getByLabel('Benchmark Name *').fill(name);
  await page.getByRole('combobox', { name: 'Benchmark Type' }).click();
  await page.getByRole('option', { name: /Higher is better/ }).click();
  await page.getByLabel('Target Value *').fill(value);
}

test('a site admin creates, edits, deactivates and deletes a site benchmark', async ({ page }) => {
  const name = `Site jump ${world.tag}`;
  const system = `System jump ${world.tag}`;
  const sql = connect();
  try {
    await sql`INSERT INTO site_benchmarks (metric_code, name, benchmark_value, comparison_operator, is_system_default)
              VALUES ('VERTICAL_JUMP', ${system}, 30, 'gte', true)`;
  } finally {
    await sql.end();
  }
  await loginAsDefaultUser(page);
  await page.goto('/benchmarks');
  const search = page.getByPlaceholder('Search benchmarks by name, metric, or description...');

  await page.getByTestId('new-benchmark-button').click();
  await fillBenchmark(page, name, '31');
  await page.getByRole('button', { name: 'Create Benchmark' }).click();
  await expect(page.getByText('Benchmark Created', { exact: true })).toBeVisible();

  await search.fill(name);
  await expect(page.getByTestId('edit-benchmark-button')).toHaveCount(1);
  await page.getByTestId('edit-benchmark-button').click();
  await page.getByLabel('Benchmark Name *').fill(`Edited ${name}`);
  await page.getByRole('button', { name: 'Update Benchmark' }).click();
  await expect(page.getByText('Benchmark Updated', { exact: true })).toBeVisible();
  await expect(page.getByText(`Edited ${name}`, { exact: true })).toBeVisible();

  await page.getByRole('switch', { name: 'Active', exact: true }).click();
  await expect(page.getByText(`Edited ${name}`, { exact: true })).toBeHidden();
  await page.getByRole('switch', { name: 'Show Inactive' }).click();
  await expect(page.getByText(`Edited ${name}`, { exact: true })).toBeVisible();

  await page.getByTestId('delete-benchmark-button').click();
  await page.getByRole('dialog').getByRole('button', { name: /^Delete/ }).click();
  await expect(page.getByText('Benchmark Deleted', { exact: true })).toBeVisible();
  await expect(page.getByTestId('edit-benchmark-button')).toHaveCount(0);

  await search.fill(system);
  await expect(page.getByTestId('delete-benchmark-button')).toBeDisabled();
});

test('an org admin creates a custom benchmark, puts it in a set and coaches see who met it', async ({ page }) => {
  const name = `Own jump ${world.tag}`;
  const setName = `Varsity ${world.tag}`;
  await world.signIn(page, 'org_admin');
  await page.goto(`/organizations/${world.org.id}/custom-benchmarks`);

  await page.getByTestId('new-custom-benchmark-button').click();
  await fillBenchmark(page, name, '29.5');
  await page.getByRole('button', { name: 'Create Benchmark' }).click();
  await expect(page.getByText('Custom Benchmark Created', { exact: true })).toBeVisible();

  await page.goto(`/organizations/${world.org.id}/benchmarks`);
  await page.getByTestId('browse-catalog-button').click();
  const catalog = page.getByRole('dialog');
  await catalog.getByRole('tab', { name: /^Custom Benchmarks/ }).click();
  const enabled = catalog.getByRole('switch');
  await expect(enabled).toHaveCount(1);
  if (!(await enabled.isChecked())) await enabled.click();
  await expect(enabled).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.getByText(name, { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Benchmark Sets' }).click();
  await page.getByTestId('new-benchmark-set-button').click();
  await page.getByLabel('Name *').fill(setName);
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Benchmark Set Created', { exact: true })).toBeVisible();
  await expect(page.getByText(setName, { exact: true })).toBeVisible();

  const [set] = (await api<Array<{ id: string; name: string }>>(page, 'get', `/api/organizations/${world.org.id}/benchmark-sets`))
    .filter((s) => s.name === setName);
  await page.goto(`/organizations/${world.org.id}/benchmark-sets/${set.id}`);
  await page.getByRole('button', { name: 'Add First Benchmark' }).click();
  await page.getByRole('dialog').getByRole('checkbox', { name: new RegExp(name) }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Add/ }).click();
  await expect(page.getByText('Benchmarks Added', { exact: true })).toBeVisible();
  await expect(page.getByText(name, { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Delete Set' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: /^Delete/ }).click();
  await expect(page).toHaveURL(/\/benchmark/);
  await expect(page.getByText(setName, { exact: true })).toHaveCount(0);

  // Ada jumps 30, Bea 29
  await page.context().clearCookies();
  await world.signIn(page, 'coach');
  for (const [athlete, met] of [[world.athletes[0], '1'], [world.athletes[1], '0']] as const) {
    await page.goto(`/athletes/${athlete.id}/benchmarks`);
    await expect(page.getByRole('heading', { name })).toBeVisible();
    // The summary tile: its number and caption together
    await expect(page.locator('div').filter({ hasText: new RegExp(`^${met}Met$`) })).toBeVisible();
  }
});

test('athletes and other organizations are refused', async ({ page }) => {
  await world.signIn(page, 'athlete');
  await page.goto(`/organizations/${world.org.id}/benchmarks`);
  await expect(page).not.toHaveURL(/\/benchmarks/);

  await page.context().clearCookies();
  await other.signIn(page, 'org_admin');
  const base = `/api/organizations/${world.org.id}`;
  const list = await page.request.get(`${base}/benchmarks/custom`);
  const create = await page.request.post(`${base}/benchmarks/custom`, {
    data: { metricCode: 'VERTICAL_JUMP', name: 'x', benchmarkValue: 1, comparisonOperator: 'gte' },
  });
  const sets = await page.request.get(`${base}/benchmark-sets`);
  expect([list.status(), create.status(), sets.status()]).toEqual([403, 403, 403]);
});
