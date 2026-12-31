import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** Sprint force-velocity profiles: from split times to a saved profile. */

// One worker: the site switch is restored in afterAll
test.describe.configure({ mode: 'serial' });

let world: World;
let off: World;
let siteWasOn = false;

test.beforeAll(async () => {
  world = await createWorld('Sprint FV', { athletes: 1, measurements: false });
  off = await createWorld('Sprint FV off', { athletes: 1, measurements: false });
  const sql = connect();
  try {
    // The site switch only matters to organizations that turned F-V on; no other spec reads it
    const [row] = await sql<Array<{ sprint_fv_enabled: boolean }>>`SELECT sprint_fv_enabled FROM site_settings LIMIT 1`;
    siteWasOn = row?.sprint_fv_enabled ?? false;
    if (row) await sql`UPDATE site_settings SET sprint_fv_enabled = true`;
    else await sql`INSERT INTO site_settings (sprint_fv_enabled) VALUES (true)`;
    await sql`UPDATE organizations SET sprint_fv_enabled = true WHERE id = ${world.org.id}`;
    for (const [metric, value] of [['DASH_10YD', 1.8], ['DASH_20YD', 2.95], ['DASH_30YD', 4.0]] as const) {
      await sql`
        INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id, team_id)
        VALUES (${world.athletes[0].id}, ${world.users.coach.id}, ${world.users.coach.id}, true, '2025-05-05', 30, ${metric}, ${value}, 's', ${world.org.id}, ${world.team.id})`;
    }
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    await sql`UPDATE site_settings SET sprint_fv_enabled = ${siteWasOn}`;
  } finally {
    await sql.end();
  }
  await world.remove();
  await off.remove();
});

test('a coach generates a profile from split times, reads it and deletes it', async ({ page }) => {
  await world.signIn(page, 'coach');
  await page.goto('/sprint-fv');
  await page.getByRole('combobox').filter({ hasText: 'Select an athlete' }).click();
  await page.getByRole('option', { name: new RegExp(world.athletes[0].name) }).click();

  await expect(page.getByText('3/4 splits')).toBeVisible();
  await page.getByRole('button', { name: 'Generate Profile' }).click();
  // No weight on file: it has to be typed
  const confirm = page.getByRole('button', { name: 'Generate Profile' }).last();
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Body Weight (lbs) *').fill('150');
  await confirm.click();

  await expect(page).toHaveURL(/\/sprint-fv\/.+/);
  await expect(page.getByText('Split Times', { exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Residual (s)' })).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();

  await page.getByRole('button', { name: 'Back to Sprint F-V' }).click();
  await page.getByRole('combobox').filter({ hasText: 'Select an athlete' }).or(page.getByRole('combobox').filter({ hasText: world.athletes[0].name })).click();
  await page.getByRole('option', { name: new RegExp(world.athletes[0].name) }).click();
  await page.getByRole('tab', { name: 'Trends' }).click();
  await expect(page.getByText(/at least 2 profiles/i)).toBeVisible();

  await page.getByRole('tab', { name: 'Profiles' }).click();
  const row = page.getByRole('row', { name: /2025-05-05/ });
  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button').click();
  await expect(row).toHaveCount(0);
});

test('an organization without Sprint F-V says so', async ({ page }) => {
  await off.signIn(page, 'coach');
  await page.goto('/sprint-fv');
  await expect(page.getByText('This feature is not enabled for your organization.', { exact: false })).toBeVisible();
});
