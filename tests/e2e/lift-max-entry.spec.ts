import { test, expect } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** A weighted lift is entered as load and reps and stored as the estimated 1RM. */

let world: World;
let code: string;
let label: string;

// The CI database has no lift metrics, so this one is its own
test.beforeAll(async () => {
  world = await createWorld('Lift', { measurements: false });
  code = `BENCH_E2E_${world.tag.toUpperCase()}`;
  label = `Bench 1RM ${world.tag}`;
  const config = {
    label: 'Reps', unit: 'reps', validationMin: 1, validationMax: 30, required: true,
    computeFormula: 'load * (1 + reps / 30)', primaryInputLabel: 'Weight Lifted', primaryInputUnit: 'lbs',
  };
  const sql = connect();
  try {
    await sql`INSERT INTO site_metrics (code, label, category, unit, metric_type, auxiliary_input_config)
              VALUES (${code}, ${label}, 'strength', 'lbs', 'higher_is_better', ${sql.json(config)})`;
    await sql`INSERT INTO organization_metrics (organization_id, metric_code) VALUES (${world.org.id}, ${code})`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    await sql`DELETE FROM measurements WHERE metric = ${code}`;
    await sql`DELETE FROM organization_metrics WHERE metric_code = ${code}`;
    await sql`DELETE FROM site_metrics WHERE code = ${code}`;
  } finally {
    await sql.end();
  }
  await world.remove();
});

test('load and reps are previewed, guarded and stored as the estimate', async ({ page }) => {
  await world.signIn(page, 'coach');
  await page.goto('/data-entry');
  await page.getByTestId('athlete-select').click();
  await page.getByTestId(`athlete-select-option-${world.athletes[0].id}`).click();
  await page.getByTestId('metric-select').click();
  await page.getByRole('option', { name: label }).click();

  await page.getByTestId('weight-quick-pick-225').click();
  await expect(page.getByTestId('paired-primary-input')).toHaveValue('225');
  await page.getByTestId('paired-auxiliary-input').fill('13');
  await expect(page.getByTestId('reps-warn-chip')).toBeVisible();
  await page.getByTestId('paired-auxiliary-input').fill('16');
  await expect(page.getByTestId('reps-redirect-prompt')).toBeVisible();

  await page.getByTestId('paired-primary-input').fill('315');
  await page.getByTestId('paired-auxiliary-input').fill('3');
  await expect(page.getByTestId('paired-computed-value')).toContainText('346.5');
  await page.getByTestId('submit-measurement').click();
  await expect(page.getByText('Measurement added successfully', { exact: true })).toBeVisible();

  const [row] = await api<Array<{ value: string; auxiliaryValue: string }>>(
    page, 'get', `/api/measurements?athleteId=${world.athletes[0].id}&organizationId=${world.org.id}`);
  expect([Number(row.value), Number(row.auxiliaryValue)]).toEqual([346.5, 3]);
});
