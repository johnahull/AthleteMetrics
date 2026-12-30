import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/** Global athletes, site admin only: list, search, detail, privacy and force unlink. */

let world: World;
let globalId: string;
let email: string;

test.beforeAll(async () => {
  world = await createWorld('Global admin', { measurements: false });
  email = `${world.users.athlete.username}@example.com`;
  const sql = connect();
  try {
    const [row] = await sql<Array<{ id: string }>>`
      INSERT INTO global_athletes (verified_emails, primary_email, canonical_first_name, canonical_last_name, canonical_full_name)
      VALUES (${[email]}, ${email}, 'Ada', ${`W${world.tag}`}, ${world.users.athlete.name}) RETURNING id`;
    globalId = row.id;
    await sql`
      INSERT INTO user_global_athlete_links (user_id, global_athlete_id, link_status, link_type, confirmed_at)
      VALUES (${world.users.athlete.id}, ${globalId}, 'confirmed', 'auto_email', now())`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    await sql`DELETE FROM global_athletes WHERE id = ${globalId}`;
  } finally {
    await sql.end();
  }
  await world?.remove();
});

test('a site admin finds a global athlete, changes its privacy and unlinks the account', async ({ page }) => {
  await loginAsDefaultUser(page);
  await page.goto('/dashboard');
  await page.getByTestId('global-athletes-menu-item').first().click();
  await expect(page.getByRole('heading', { name: 'Global Athletes', exact: true })).toBeVisible();
  await expect(page.getByTestId('stat-total-athletes')).toHaveText(/^[1-9]\d*$/);

  await page.getByTestId('search-input').fill('no-such-person-zzz');
  await expect(page.getByTestId(`global-athlete-${globalId}`)).toHaveCount(0);
  await page.getByTestId('search-input').fill(email);
  await page.getByTestId(`global-athlete-${globalId}`).click();

  await expect(page.getByRole('heading', { name: world.users.athlete.name })).toBeVisible();
  await expect(page.getByText(`${world.org.name} (athlete)`)).toBeVisible();

  const privacy = page.getByTestId('privacy-toggle');
  await expect(privacy).toBeChecked();
  await privacy.click();
  await page.getByRole('button', { name: 'Update Settings' }).click();
  await expect(privacy).not.toBeChecked();
  await page.reload();
  await expect(privacy).not.toBeChecked();

  await page.getByTestId(`unlink-${world.users.athlete.id}`).click();
  await page.getByRole('button', { name: 'Unlink', exact: true }).last().click();
  await expect(page.getByText('No linked users')).toBeVisible();
});

test('an org admin is turned away and sees no menu entry', async ({ page }) => {
  await world.signIn(page, 'org_admin');
  await page.goto('/global-athletes');
  await expect(page).not.toHaveURL(/global-athletes/);
  await expect(page.getByRole('heading', { name: 'Dashboard Overview' })).toBeVisible();
  await expect(page.getByTestId('global-athletes-menu-item')).toHaveCount(0);
  expect((await page.request.get('/api/admin/global-athletes')).status()).toBe(403);
});
