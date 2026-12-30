import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** /admin/measurements: bulk verify and unverify, a large result set, and who may do what. */

let world: World;
let big: World;

test.beforeAll(async () => {
  world = await createWorld('Bulk verify', { athletes: 2 });
  big = await createWorld('Bulk verify big', { athletes: 1, measurements: false });
  const sql = connect();
  try {
    await sql`
      INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id)
      SELECT ${big.athletes[0].id}, ${big.users.coach.id}, ${big.users.coach.id}, true, CURRENT_DATE - (n % 30), 30, 'VERTICAL_JUMP', 30, 'in', ${big.org.id}
      FROM generate_series(1, 501) AS n`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    await sql`DELETE FROM measurements WHERE organization_id = ${big.org.id}`;
  } finally {
    await sql.end();
  }
  await world.remove();
  await big.remove();
});

/** Opens the page on one organization's rows only: other specs write measurements at the same time. */
async function openFor(page: Page, organizationId: string) {
  await loginAsDefaultUser(page);
  await page.goto('/admin/measurements');
  await page.getByRole('button', { name: /Filters/ }).first().click();
  await page.locator('select[name="organizationId"]').selectOption(organizationId);
}

async function confirm(page: Page, action: 'Verify' | 'Unverify') {
  await page.getByRole('button', { name: `${action} Selected`, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: new RegExp(`^${action}`) }).click();
}

test('a site admin unverifies selected results and verifies them again', async ({ page }) => {
  await openFor(page, world.org.id);
  const status = page.locator('select[name="verificationStatus"]');
  const selectAll = page.getByRole('checkbox', { name: 'Select all measurements on current page' });
  // 2 athletes, 2 metrics, 3 days
  await expect(page.getByText('Showing 1-12 of 12 measurements', { exact: true }).first()).toBeVisible();

  await selectAll.check();
  await expect(page.getByText('12 selected', { exact: true })).toBeVisible();
  await confirm(page, 'Unverify');
  await expect(page.getByText('12 selected', { exact: true })).toHaveCount(0);
  await expect(page.getByText('No measurements found matching your filters.')).toBeVisible();

  await status.selectOption('unverified');
  await expect(page.getByText('Showing 1-12 of 12 measurements', { exact: true }).first()).toBeVisible();
  await selectAll.check();

  // A request that fails keeps the selection for another try
  await page.route('**/api/measurements/bulk-verify', (route) => route.abort('failed'));
  await confirm(page, 'Verify');
  await expect(page.getByText('Error verifying measurements', { exact: true })).toBeVisible();
  await expect(page.getByText('12 selected', { exact: true })).toBeVisible();
  await page.unroute('**/api/measurements/bulk-verify');

  await confirm(page, 'Verify');
  await expect(page.getByText('No measurements found matching your filters.')).toBeVisible();
  await status.selectOption('verified');
  await expect(page.getByText('Showing 1-12 of 12 measurements', { exact: true }).first()).toBeVisible();
});

test('more than 500 results are paged, "All" is capped and a large export asks first', async ({ page }) => {
  await openFor(page, big.org.id);
  const showing = (range: string) => expect(page.getByText(`Showing ${range} of 501 measurements`, { exact: true }).first()).toBeVisible();
  await showing('1-25');

  await page.getByRole('button', { name: 'Next' }).click();
  await showing('26-50');

  // The page size list is the one with an "All" option of value 0
  await page.locator('select').filter({ has: page.locator('option[value="0"]') }).selectOption('0');
  await showing('1-500');
  await expect(page.getByRole('button', { name: 'Next' })).toHaveCount(0);

  await page.getByTestId('export-csv-button').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('501');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('a coach may verify only rows of their own organizations, and unverify nothing', async ({ page }) => {
  await world.signIn(page, 'coach');
  const data = { measurementIds: [crypto.randomUUID()] };
  const verify = await page.request.post('/api/measurements/bulk-verify', { data });
  expect(verify.status()).toBe(207);
  expect((await verify.json()).verified).toBe(0);
  expect((await page.request.post('/api/measurements/bulk-unverify', { data })).status()).toBe(403);
});

test('an org admin cannot unverify, and is sent away from the site page', async ({ page }) => {
  await world.signIn(page, 'org_admin');
  const data = { measurementIds: [crypto.randomUUID()] };
  expect((await page.request.post('/api/measurements/bulk-unverify', { data })).status()).toBe(403);
  await page.goto('/admin/measurements');
  await expect(page).not.toHaveURL(/\/admin\/measurements/);
});

test('signed out, both bulk routes are refused', async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  for (const route of ['bulk-verify', 'bulk-unverify']) {
    const response = await context.request.post(`/api/measurements/${route}`, { data: { measurementIds: ['x'] } });
    expect([401, 403]).toContain(response.status());
  }
  await context.close();
});
