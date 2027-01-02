import { test, expect, type Page } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** Coach data entry: one measurement (then edited and deleted on the profile) and the batch grid with its wizard. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Entry', { athletes: 4, measurements: false });
  // A CI database has no 10/5 metrics; an existing row is left as it is
  const sql = connect();
  await sql`
    INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision)
    VALUES ('RSI_105', 'RSI 10/5', 'Power', 'ratio', 'higher_is_better', false, true, 910, 2),
      ('RSI_105_HEIGHT', 'RSI 10/5 height', 'Power', 'in', 'higher_is_better', false, true, 911, 1),
      ('RSI_105_GCT', 'RSI 10/5 contact', 'Power', 's', 'lower_is_better', false, true, 912, 3)
    ON CONFLICT (code) DO NOTHING`;
  await sql`
    INSERT INTO organization_metrics (organization_id, metric_code)
    VALUES (${world.org.id}, 'RSI_105'), (${world.org.id}, 'RSI_105_HEIGHT'), (${world.org.id}, 'RSI_105_GCT')
    ON CONFLICT DO NOTHING`;
  await sql.end();
});

test.afterAll(async () => {
  await world.remove();
});

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

type Row = { userId: string; metric: string; value: string; notes: string | null; isVerified: boolean };
const stored = (page: Page, athlete: number) =>
  api<Row[]>(page, 'get', `/api/measurements?athleteId=${world.athletes[athlete].id}&organizationId=${world.org.id}`);

async function openBatch(page: Page) {
  await page.goto('/data-entry');
  await page.getByRole('tab', { name: 'Batch Entry' }).click();
  await expect(page.getByTestId('batch-add-row')).toBeVisible();
}

async function fillRow(page: Page, index: number, athlete: number, metric: string, value: string) {
  await page.getByTestId(`batch-athlete-${index}`).selectOption(world.athletes[athlete].id);
  await page.getByTestId(`batch-metric-${index}`).selectOption(metric);
  await page.getByTestId(`batch-value-${index}`).fill(value);
}

test('single entry is saved, then edited and deleted on the athlete profile', async ({ page }) => {
  await page.goto('/data-entry');
  await expect(page.getByTestId('submit-measurement')).toBeDisabled();

  await page.getByTestId('athlete-select').click();
  await page.getByTestId(`athlete-select-option-${world.athletes[0].id}`).click();
  await page.getByTestId('metric-select').click();
  await page.getByRole('option', { name: 'Vertical Jump' }).click();
  await page.getByTestId('measurement-value').fill('31.5');
  await page.getByTestId('submit-measurement').click();
  await expect(page.getByText('Measurement added successfully', { exact: true })).toBeVisible();

  const [row] = await api<Array<{ id: string }>>(
    page, 'get', `/api/measurements?athleteId=${world.athletes[0].id}&organizationId=${world.org.id}`);

  await page.goto(`/athletes/${world.athletes[0].id}`);
  await page.getByTestId(`button-edit-measurement-${row.id}`).click();
  await page.getByTestId('input-edit-value').fill('33.5');
  await page.getByRole('dialog').getByRole('button', { name: /save|update/i }).click();
  await expect(page.getByText('Measurement updated successfully', { exact: true })).toBeVisible();
  expect(Number((await stored(page, 0))[0].value)).toBe(33.5);

  await page.getByTestId(`button-delete-measurement-${row.id}`).click();
  await page.getByRole('alertdialog').getByRole('button', { name: /delete/i }).click();
  await expect(page.getByTestId(`button-delete-measurement-${row.id}`)).toHaveCount(0);
  expect(await stored(page, 0)).toEqual([]);
});

test('a 10/5 set is saved together and shown together in the history panel', async ({ page }) => {
  await page.goto('/data-entry');
  await page.getByTestId('athlete-select').click();
  await page.getByTestId(`athlete-select-option-${world.athletes[3].id}`).click();
  await page.getByTestId('metric-select').click();
  await page.getByRole('option', { name: /^RSI.*(10\/5 Repeat Hop\)|10\/5)$/ }).first().click();
  await page.getByTestId('measurement-value').fill('1.74');
  await page.getByTestId('hop-height').fill('15.4');
  await page.getByTestId('hop-contactTime').fill('0.22');
  await page.getByTestId('submit-measurement').click();
  await expect(page.getByText('Measurement added successfully', { exact: true })).toBeVisible();
  await expect(page.getByTestId('hop-height')).toHaveValue('');

  const rows = await api<Array<{ metric: string; calculationMetadata: { runId?: string } }>>(
    page, 'get', `/api/measurements?athleteId=${world.athletes[3].id}&organizationId=${world.org.id}`);
  expect(rows.map((r) => r.metric).sort()).toEqual(['RSI_105', 'RSI_105_GCT', 'RSI_105_HEIGHT']);
  expect(new Set(rows.map((r) => r.calculationMetadata.runId)).size).toBe(1);

  await page.goto(`/athletes/${world.athletes[3].id}`);
  await page.getByRole('button', { name: /^View RSI.*history$/ }).first().click();
  await expect(page.getByRole('list', { name: 'Attempts' })).toContainText(/1\.74.*(height|contact|RSI)/);
});

test('a third decimal is saved and shown', async ({ page }) => {
  for (const [metric, value] of [['10-Yard Fly, 20 yd run-in', '0.183'], ['Vertical Jump', '28.125']]) {
    await page.goto('/data-entry');
    await page.getByTestId('athlete-select').click();
    await page.getByTestId(`athlete-select-option-${world.athletes[2].id}`).click();
    await page.getByTestId('metric-select').click();
    await page.getByRole('option', { name: metric, exact: true }).click();
    await page.getByTestId('measurement-value').fill(value);
    await page.getByTestId('submit-measurement').click();
    await expect(page.getByText('Measurement added successfully', { exact: true })).toBeVisible();
  }
  expect((await stored(page, 2)).map((m) => Number(m.value)).sort()).toEqual([0.183, 28.125]);

  await page.goto(`/athletes/${world.athletes[2].id}`);
  await expect(page.getByText(/0\.183/).first()).toBeVisible();
  await expect(page.getByText(/28\.125/).first()).toBeVisible();
});

test('batch grid adds, copies, deletes and saves rows', async ({ page }) => {
  await openBatch(page);
  await expect(page.getByTestId('batch-save-all')).toBeDisabled();

  await page.getByTestId('batch-add-row').click();
  await fillRow(page, 0, 0, 'VERTICAL_JUMP', '27.5');
  await page.getByTestId('batch-notes-0').fill('first');
  await page.getByTestId('batch-copy-row').click();
  await expect(page.getByTestId('batch-athlete-1')).toHaveValue('');
  await expect(page.getByTestId('batch-metric-1')).toHaveValue('VERTICAL_JUMP');
  await expect(page.getByTestId('batch-value-1')).toHaveValue('27.5');
  await page.getByTestId('batch-athlete-1').selectOption(world.athletes[1].id);
  await page.getByTestId('batch-value-1').fill('29.5');

  await page.getByTestId('batch-add-row').click();
  await page.getByTestId('batch-delete-row-2').click();
  await expect(page.getByTestId(/^batch-row-/)).toHaveCount(2);

  // Enter moves to the same cell of the next row
  await page.getByTestId('batch-value-0').press('Enter');
  await expect(page.getByTestId('batch-value-1')).toBeFocused();

  await page.getByTestId('batch-save-all').click();
  await expect(page.getByText('2 measurements saved successfully', { exact: true })).toBeVisible();
  await expect(page.getByTestId(/^batch-row-/)).toHaveCount(0);
  expect((await stored(page, 0)).map((m) => [Number(m.value), m.notes])).toEqual([[27.5, 'first']]);
  expect((await stored(page, 1)).map((m) => Number(m.value))).toEqual([29.5]);
});

test('an incomplete row is not sent, and a refused save keeps the rows', async ({ page }) => {
  let posts = 0;
  await page.route('**/api/measurements/batch', (route) => {
    posts++;
    return route.fulfill({ status: 400, json: { message: 'Row 1 was refused' } });
  });
  await openBatch(page);
  await page.getByTestId('batch-add-row').click();
  await page.getByTestId('batch-save-all').click();
  await expect(page.getByText('Athlete is required').first()).toBeVisible();
  expect(posts).toBe(0);

  await fillRow(page, 0, 2, 'VERTICAL_JUMP', '25');
  await page.getByTestId('batch-save-all').click();
  await expect(page.getByText('Row 1 was refused', { exact: true })).toBeVisible();
  await expect(page.getByTestId('batch-value-0')).toHaveValue('25');
});

test('an unsaved grid comes back after a reload, until it is cleared', async ({ page }) => {
  await page.clock.install();
  await openBatch(page);
  await page.getByTestId('batch-add-row').click();
  await fillRow(page, 0, 0, 'VERTICAL_JUMP', '26.5');
  // The draft is written every 30 seconds
  await page.clock.fastForward(31_000);
  await page.reload();
  await page.getByRole('tab', { name: 'Batch Entry' }).click();
  await expect(page.getByTestId('batch-value-0')).toHaveValue('26.5');
  await expect(page.getByTestId('batch-athlete-0')).toHaveValue(world.athletes[0].id);

  await page.getByTestId('batch-clear-all').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear All' }).click();
  await expect(page.getByTestId(/^batch-row-/)).toHaveCount(0);
  await page.reload();
  await page.getByRole('tab', { name: 'Batch Entry' }).click();
  await expect(page.getByTestId('batch-add-row')).toBeVisible();
  await expect(page.getByTestId(/^batch-row-/)).toHaveCount(0);
});

test('quick setup builds a row per athlete, metric and repeat', async ({ page }) => {
  await openBatch(page);
  await page.getByTestId('batch-quick-setup').click();
  const wizard = page.getByRole('dialog', { name: 'Quick Setup Wizard' });
  const next = wizard.getByRole('button', { name: 'Next' });
  await expect(next).toBeDisabled();
  await wizard.getByText(world.athletes[0].name).click();
  await wizard.getByText(world.athletes[1].name).click();
  await next.click();

  await expect(next).toBeDisabled();
  await wizard.getByRole('checkbox', { name: 'Vertical Jump' }).check();
  await next.click();
  await wizard.getByTestId('wizard-date').fill('2025-03-04');
  await wizard.getByTestId('wizard-measurements-per-athlete').fill('2');
  await next.click();
  await expect(wizard.getByTestId('wizard-summary')).toContainText('4');

  await wizard.getByRole('button', { name: 'Back' }).click();
  await expect(wizard.getByTestId('wizard-date')).toHaveValue('2025-03-04');
  await next.click();
  await wizard.getByRole('button', { name: 'Generate Grid' }).click();

  await expect(page.getByTestId(/^batch-row-/)).toHaveCount(4);
  await expect(page.getByTestId('batch-athlete-0')).toHaveValue(world.athletes[0].id);
  await expect(page.getByTestId('batch-athlete-3')).toHaveValue(world.athletes[1].id);
  await expect(page.getByTestId('batch-metric-3')).toHaveValue('VERTICAL_JUMP');
  await expect(page.getByTestId('batch-date-3')).toHaveValue('2025-03-04');
});

test('a phone gets cards instead of the table', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await openBatch(page);
  await page.getByTestId('batch-add-row').click();
  await expect(page.getByRole('table')).toHaveCount(0);
  const card = page.getByTestId('batch-card-view');
  await card.getByRole('combobox').first().selectOption(world.athletes[0].id);
  await card.getByTestId('batch-card-value').fill('24.5');
  await page.getByTestId('batch-add-row').click();
  await card.getByRole('button', { name: /next/i }).click();
  // The second entry must not show what the first one holds
  await expect(card.getByRole('combobox').first()).toHaveValue('');
  await expect(card.getByTestId('batch-card-value')).toHaveValue('0');
  await card.getByRole('button', { name: /prev/i }).click();
  await expect(card.getByTestId('batch-card-value')).toHaveValue('24.5');
});
