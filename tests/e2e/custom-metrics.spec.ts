import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** An organization's own metrics, on /organizations/:id/metrics (only where the site enabled them). */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Custom metrics', { athletes: 1 });
  const sql = connect();
  try {
    await sql`UPDATE organizations SET custom_metrics_enabled = true WHERE id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  await world.remove();
});

test('an org admin creates, edits, archives and restores a custom metric; a coach only views it', async ({ page }) => {
  const name = `Sled Push ${world.tag}`;
  const renamed = `Sled Drag ${world.tag}`;
  await world.signIn(page, 'org_admin');
  await page.goto(`/organizations/${world.org.id}/metrics`);

  await page.getByTestId('new-custom-metric-button').click();
  await page.getByLabel('Metric Name *').fill(name);
  await page.getByLabel('Unit', { exact: true }).fill('s');
  await page.getByRole('button', { name: 'Create Metric' }).click();
  await expect(page.getByText('Metric Created', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: `Edit ${name}` }).click();
  await page.getByLabel('Metric Name *').fill(renamed);
  await page.getByRole('button', { name: 'Update Metric' }).click();
  await expect(page.getByRole('button', { name: `Edit ${renamed}` })).toBeVisible();

  await page.getByRole('button', { name: `Archive ${renamed}` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByRole('button', { name: `Edit ${renamed}` })).toHaveCount(0);

  await page.getByRole('switch', { name: 'Show Archived' }).click();
  await page.getByRole('button', { name: `Restore ${renamed}` }).click();
  await expect(page.getByRole('button', { name: `Archive ${renamed}` })).toBeVisible();

  await page.context().clearCookies();
  await world.signIn(page, 'coach');
  await page.goto(`/organizations/${world.org.id}/metrics`);
  await expect(page.getByRole('button', { name: `View details for ${renamed}` })).toBeVisible();
  await expect(page.getByTestId('new-custom-metric-button')).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Edit ${renamed}` })).toHaveCount(0);
});

test('a derived custom metric is saved only with a valid formula', async ({ page }) => {
  const name = `Power Index ${world.tag}`;
  await world.signIn(page, 'org_admin');
  await page.goto(`/organizations/${world.org.id}/metrics`);
  await page.getByTestId('new-custom-metric-button').click();
  await page.getByLabel('Metric Name *').fill(name);
  await page.getByRole('tab', { name: 'Derived' }).click();
  await page.getByRole('switch', { name: 'Derived Metric' }).click();
  const formula = page.getByPlaceholder(/FLY10_TIME \* 2\.5/);
  await formula.fill('NO_SUCH_METRIC * 2');
  await expect(page.getByText(/unknown metric: no_such_metric/i)).toBeVisible();
  await formula.fill('VERTICAL_JUMP * 2');
  await expect(page.getByText(/unknown metric/i)).toHaveCount(0);
  await page.getByRole('button', { name: 'Create Metric' }).click();
  await expect(page.getByRole('button', { name: `Edit ${name}` })).toBeVisible();
});

test('an athlete cannot open the page or create a metric', async ({ page }) => {
  await world.signIn(page, 'athlete');
  await page.goto(`/organizations/${world.org.id}/metrics`);
  await expect(page).not.toHaveURL(/\/metrics/);
  const response = await page.request.post(`/api/organizations/${world.org.id}/custom-metrics`, {
    data: { label: 'Denied', metricType: 'lower_is_better', unit: 's' },
  });
  expect(response.status()).toBe(403);
});
