import { test, expect, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';

/**
 * Report templates: save wizard choices as an organization template, start a report from it, manage templates,
 * and combine several benchmark sets in one report.
 */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Report templates', { measurements: false });
  const sql = connect();
  try {
    await sql`UPDATE organizations SET benchmarks_enabled = true WHERE id = ${world.org.id}`;
    for (const [i, name] of ['Sprint set', 'Speed set'].entries()) {
      const [benchmark] = await sql<Array<{ id: string }>>`
        INSERT INTO custom_benchmarks (organization_id, metric_code, name, benchmark_value, comparison_operator)
        VALUES (${world.org.id}, 'FLY10_TIME', ${`${name} target`}, ${1.2 + i / 10}, 'lte') RETURNING id`;
      await sql`INSERT INTO organization_benchmarks (organization_id, benchmark_id, benchmark_type, display_order) VALUES (${world.org.id}, ${benchmark.id}, 'custom', ${i})`;
      const [set] = await sql<Array<{ id: string }>>`INSERT INTO benchmark_sets (organization_id, name) VALUES (${world.org.id}, ${name}) RETURNING id`;
      await sql`INSERT INTO benchmark_set_items (set_id, benchmark_id, benchmark_type) VALUES (${set.id}, ${benchmark.id}, 'custom')`;
    }
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => { await world?.remove(); });
test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

const next = (page: Page) => page.getByRole('button', { name: /^Next/ }).click();

async function openWizard(page: Page) {
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Create Report' }).click();
  await expect(page.getByText('Step 1 of 8')).toBeVisible();
}

/** Team report wizard from step 1 to step 6 (benchmarks), with the fly time picked. */
async function toBenchmarksStep(page: Page) {
  await openWizard(page);
  await next(page);
  await page.getByLabel('Report Name *').fill('Template report');
  await next(page); // timeframe
  await next(page); // metrics
  await page.locator('#FLY10_TIME').click();
  await next(page);
}

async function saveAsTemplate(page: Page, name: string) {
  await next(page); // filters
  await next(page); // charts
  await page.getByRole('button', { name: 'Save as template' }).click();
  await page.getByLabel(/Template name/i).fill(name);
  await page.getByRole('button', { name: 'Save template' }).click();
}

test('a template saved from the wizard prefills the next report, and its name is unique', async ({ page }) => {
  const name = `Wizard template ${world.tag}`;
  await toBenchmarksStep(page);
  await saveAsTemplate(page, name);
  await expect(page.getByRole('dialog', { name: 'Save as template' })).toBeHidden({ timeout: 15_000 });

  await openWizard(page);
  await page.getByRole('combobox', { name: /Start from template/i }).click();
  await page.getByRole('option', { name }).click();
  await next(page);
  await page.getByLabel('Report Name *').fill('From template');
  await next(page);
  await next(page);
  await expect(page.locator('#FLY10_TIME')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#VERTICAL_JUMP')).toHaveAttribute('aria-checked', 'false');

  await toBenchmarksStep(page);
  await saveAsTemplate(page, name);
  await expect(page.getByText(/already exists/i).first()).toBeVisible();
});

test('templates are created, renamed and deleted on the manage page', async ({ page }) => {
  const name = `Managed ${world.tag}`;
  await page.goto('/reports');
  await page.getByRole('link', { name: 'Manage templates' }).click();
  await expect(page).toHaveURL(/\/reports\/templates$/);

  await page.getByRole('link', { name: /New template/ }).click();
  await page.getByLabel(/Template name/i).fill(name);
  await page.getByRole('region', { name: /Metrics/ }).getByRole('checkbox').first().check();
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();

  await page.getByRole('link', { name: `Edit ${name}` }).click();
  await page.getByLabel(/Template name/i).fill(`${name} v2`);
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByRole('heading', { name: `${name} v2` })).toBeVisible();

  await page.getByRole('button', { name: `Delete ${name} v2` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: `${name} v2` })).toBeHidden();
  const templates = await api(page, 'get', `/api/organizations/${world.org.id}/report-templates`);
  expect(JSON.stringify(templates)).not.toContain(name);
});

test('two benchmark sets are combined in one report', async ({ page }) => {
  await toBenchmarksStep(page);
  for (const set of ['Sprint set', 'Speed set']) {
    await page.getByRole('combobox').filter({ hasText: /Add a benchmark set/i }).click();
    await page.getByRole('option', { name: new RegExp(set) }).click();
  }
  await expect(page.getByText(/Benchmarks from set:/)).toHaveCount(2);
  await next(page);
  await next(page);
  const request = page.waitForRequest((r) => r.url().endsWith('/api/reports') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Create Report', exact: true }).last().click();
  const { config } = (await request).postDataJSON();
  expect(config.benchmarks.setNames.sort()).toEqual(['Speed set', 'Sprint set']);
  expect(config.benchmarks.custom).toHaveLength(2);
});
