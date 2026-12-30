import { test, expect } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';

/** The Explanations tab of the custom metric form (issue #367). */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Metric editor', { measurements: false });
  const sql = connect();
  try {
    await sql`UPDATE organizations SET custom_metrics_enabled = true WHERE id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
});
test.afterAll(async () => { await world?.remove(); });

test('an org admin writes the explanations of a custom metric', async ({ page }) => {
  await world.signIn(page, 'org_admin');
  await page.goto(`/organizations/${world.org.id}/custom-metrics`);
  await page.getByTestId('new-custom-metric-button').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[name="label"]').fill(`Broad hop ${world.tag}`);
  await dialog.locator('input[name="unit"]').fill('in');
  await dialog.getByRole('tab', { name: 'Explanations' }).click();
  await dialog.locator('input[name="shortDescription"]').fill('A short description for the glossary.');
  await dialog.locator('textarea[name="whatItMeasures"]').fill('Horizontal distance from a standing start.');
  await dialog.locator('textarea[name="whyItMatters"]').fill('Lower body power.');
  const created = page.waitForResponse((r) => r.url().includes('/custom-metrics') && r.request().method() === 'POST');
  await dialog.locator('button[type="submit"]').click();
  expect((await created).status()).toBe(201);
  await expect(dialog).toBeHidden();

  const metrics = await api(page, 'get', `/api/organizations/${world.org.id}/custom-metrics`);
  expect(JSON.stringify(metrics)).toContain('Horizontal distance from a standing start.');
});
