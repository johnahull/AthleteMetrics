import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { api, createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** The site metric catalog (/metrics) and an organization's own choice from it (/organizations/:id/metrics). */

let world: World;
let TAG: string;

test.beforeAll(async () => {
  world = await createWorld('Metrics', { athletes: 2 });
  TAG = world.tag.toUpperCase();
  const sql = connect();
  try {
    // No sports are seeded in CI
    await sql`INSERT INTO site_sports (code, name) VALUES (${`SOC_${TAG}`}, ${`Soccer ${world.tag}`}), (${`FOOT_${TAG}`}, ${`Football ${world.tag}`})`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    const own = `%_${TAG}`;
    await sql`DELETE FROM measurements WHERE metric LIKE ${own}`;
    await sql`DELETE FROM organization_metrics WHERE metric_code LIKE ${own}`;
    // Derived metrics before their sources
    await sql`DELETE FROM site_metrics WHERE code LIKE ${own} AND is_derived`;
    await sql`DELETE FROM site_metrics WHERE code LIKE ${own}`;
    await sql`DELETE FROM site_sports WHERE code LIKE ${own}`;
  } finally {
    await sql.end();
  }
  await world.remove();
});

async function openAddDialog(page: Page, code: string, label: string) {
  await page.getByTestId('add-metric-button').click();
  await page.getByTestId('metric-code-input').fill(code);
  await page.getByTestId('metric-label-input').fill(label);
  await page.getByTestId('metric-unit-input').fill('s');
}

test('a site admin creates a metric, edits, disables and deletes it', async ({ page }) => {
  const code = `CATALOG_${TAG}`;
  await loginAsDefaultUser(page);
  await page.goto('/metrics');

  await openAddDialog(page, code, `Catalog ${world.tag}`);
  await page.getByTestId('save-metric-button').click();
  const row = page.getByTestId(`metric-row-${code}`);
  await expect(page.getByTestId('metric-form-dialog')).toBeHidden();
  await expect(row.getByTestId('sports-cell')).toHaveText('All Sports');

  // The code is taken now
  await openAddDialog(page, code, 'Second');
  await page.getByTestId('save-metric-button').click();
  await expect(page.getByText('Create failed', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('metric-form-dialog')).toBeHidden();

  const sql = connect();
  try {
    await sql`UPDATE site_metrics SET sport_associations = ${[`SOC_${TAG}`]} WHERE code = ${code}`;
  } finally {
    await sql.end();
  }
  await page.reload();
  await expect(row.getByTestId('sports-cell')).toContainText(`Soccer ${world.tag}`);
  await page.getByTestId(`edit-metric-${code}`).click();
  await page.getByTestId('metric-label-input').fill(`Renamed ${world.tag}`);
  await page.getByTestId(`remove-sport-SOC_${TAG}`).click();
  await page.getByTestId('save-metric-button').click();
  await expect(row).toContainText(`Renamed ${world.tag}`);
  await expect(row.getByTestId('sports-cell')).toHaveText('All Sports');

  await page.getByTestId(`toggle-metric-${code}`).click();
  await page.getByTestId('confirm-disable').click();
  await expect(row).toContainText('Inactive');

  await page.getByTestId(`delete-metric-${code}`).click();
  await page.getByTestId('confirm-delete').click();
  await expect(row).toHaveCount(0);
});

// App bug: react-popover nests newer focus-scope/dismissable-layer than react-dialog, so the list opens but
// its options cannot be clicked. Align the @radix-ui versions, then enable.
test.fixme('a sport can be picked in the metric dialog', async ({ page }) => {
  await loginAsDefaultUser(page);
  await page.goto('/metrics');
  await page.getByTestId('add-metric-button').click();
  await page.getByTestId('sport-multi-select').click();
  await page.getByTestId(`sport-option-SOC_${TAG}`).click();
  await expect(page.getByTestId(`sport-badge-SOC_${TAG}`)).toBeVisible();
});

test('default metrics and metrics with results cannot be deleted', async ({ page }) => {
  const code = `USED_${TAG}`;
  const sql = connect();
  try {
    await sql`INSERT INTO site_metrics (code, label, unit, metric_type) VALUES (${code}, ${`Used ${world.tag}`}, 's', 'lower_is_better')`;
    await sql`INSERT INTO measurements (user_id, submitted_by, date, age, metric, value, units, organization_id)
              VALUES (${world.athletes[0].id}, ${world.users.coach.id}, CURRENT_DATE, 30, ${code}, 1, 's', ${world.org.id})`;
  } finally {
    await sql.end();
  }
  await loginAsDefaultUser(page);
  await page.goto('/metrics');

  await expect(page.getByTestId('delete-metric-VERTICAL_JUMP')).toBeDisabled();
  await page.getByTestId(`delete-metric-${code}`).click();
  await page.getByTestId('confirm-delete').click();
  await expect(page.getByText('Delete failed', { exact: true })).toBeVisible();
  await expect(page.getByTestId(`metric-row-${code}`)).toBeVisible();
});

test('only a site admin can change the catalog', async ({ page }) => {
  await world.signIn(page, 'org_admin');
  const create = await page.request.post('/api/metrics', { data: { code: `DENIED_${TAG}`, label: 'x', unit: 's' } });
  const remove = await page.request.delete('/api/metrics/VERTICAL_JUMP');
  expect([create.status(), remove.status()]).toEqual([403, 403]);
});

test('an org admin turns a metric off and renames another, which data entry follows', async ({ page }) => {
  await world.signIn(page, 'org_admin');
  await page.goto(`/organizations/${world.org.id}/metrics`);
  await page.getByTestId('toggle-metric-RSI').click();
  await page.getByTestId('save-metric-changes').click();
  await expect(page.getByText('Metrics updated', { exact: true })).toBeVisible();
  await page.getByTestId('edit-custom-label-VERTICAL_JUMP').click();
  await page.getByTestId('custom-label-input-VERTICAL_JUMP').fill(`Hops ${world.tag}`);
  await page.getByTestId('save-custom-label-VERTICAL_JUMP').click();
  await expect(page.getByTestId('edit-custom-label-VERTICAL_JUMP')).toContainText(`Hops ${world.tag}`);

  await page.goto('/data-entry');
  await page.getByTestId('metric-select').click();
  await expect(page.getByRole('option', { name: `Hops ${world.tag}` })).toBeVisible();
  await expect(page.getByRole('option', { name: /^Reactive Strength Index/ })).toHaveCount(0);
});

test('the sport filter keeps that sport and untagged metrics', async ({ page }) => {
  const sql = connect();
  try {
    for (const [code, sports] of [[`SOCCER_${TAG}`, [`SOC_${TAG}`]], [`FOOTBALL_${TAG}`, [`FOOT_${TAG}`]]] as const) {
      await sql`INSERT INTO site_metrics (code, label, unit, metric_type, sport_associations)
                VALUES (${code}, ${code}, 's', 'lower_is_better', ${sports as unknown as string[]})`;
    }
  } finally {
    await sql.end();
  }
  await world.signIn(page, 'org_admin');
  await page.goto(`/organizations/${world.org.id}/metrics`);
  await page.getByTestId('sport-filter-dropdown').click();
  await page.getByTestId(`sport-filter-option-SOC_${TAG}`).click();

  await expect(page.getByTestId(`org-metric-row-SOCCER_${TAG}`)).toBeVisible();
  await expect(page.getByTestId('org-metric-row-VERTICAL_JUMP')).toBeVisible();
  await expect(page.getByTestId(`org-metric-row-FOOTBALL_${TAG}`)).toHaveCount(0);
});

test('a derived metric is calculated from entered results and not offered to athletes', async ({ page }) => {
  const code = `DOUBLE_${TAG}`;
  await loginAsDefaultUser(page);
  await page.goto('/metrics');
  await openAddDialog(page, code, `Double ${world.tag}`);
  await page.getByTestId('is-derived-switch').click();
  await page.getByTestId('formula-input').fill('NO_SUCH_METRIC * 2');
  await expect(page.getByTestId('metric-form-dialog')).toContainText(/unknown metric: no_such_metric/i);
  await page.getByTestId('formula-input').fill('VERTICAL_JUMP * 2');
  await expect(page.getByText('Formula valid - uses: VERTICAL_JUMP')).toBeVisible();
  await page.getByTestId('save-metric-button').click();
  await expect(page.getByTestId(`metric-row-${code}`)).toBeVisible();

  const sql = connect();
  try {
    await sql`INSERT INTO organization_metrics (organization_id, metric_code) VALUES (${world.org.id}, ${code}) ON CONFLICT DO NOTHING`;
  } finally {
    await sql.end();
  }
  await page.context().clearCookies();
  await world.signIn(page, 'coach');
  const athleteId = world.athletes[1].id;
  await api(page, 'post', '/api/measurements', { userId: athleteId, metric: 'VERTICAL_JUMP', value: 21, date: '2025-05-05', teamId: world.team.id, organizationId: world.org.id });
  await expect.poll(async () => (await api<Array<{ metric: string; value: string }>>(
    page, 'get', `/api/measurements?athleteId=${athleteId}&organizationId=${world.org.id}&metric=${code}`)).map((m) => Number(m.value)),
  ).toContain(42);

  await page.context().clearCookies();
  await world.signIn(page, 'athlete');
  await page.goto('/my-measurements/add');
  await page.getByRole('combobox', { name: 'Metric' }).click();
  // A metric no other test here renames or turns off
  await expect(page.getByRole('option', { name: /^40-Yard Dash/ })).toBeVisible();
  await expect(page.getByRole('option', { name: new RegExp(`Double ${world.tag}`) })).toHaveCount(0);
});
