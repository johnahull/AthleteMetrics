import { test, expect } from '@playwright/test';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/** An athlete's own global profile: linked accounts, and the two privacy switches. */

let world: World;
let globalId: string;

test.beforeAll(async () => {
  world = await createWorld('Global profile', { measurements: false });
  const email = `${world.users.athlete.username}@example.com`;
  const sql = connect();
  try {
    const [row] = await sql<Array<{ id: string }>>`
      INSERT INTO global_athletes (verified_emails, primary_email, canonical_first_name, canonical_last_name, canonical_full_name)
      VALUES (${[email]}, ${email}, 'Ada', ${`W${world.tag}`}, ${world.users.athlete.name}) RETURNING id`;
    globalId = row.id;
    // Not 'auto_email': an automatic link stays inactive until the address is proven
    await sql`
      INSERT INTO user_global_athlete_links (user_id, global_athlete_id, link_status, link_type, confirmed_at)
      VALUES (${world.users.athlete.id}, ${globalId}, 'confirmed', 'athlete_claimed', now())`;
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

test('an athlete sees their linked account and changes what is shared', async ({ page }) => {
  await world.signIn(page, 'athlete');
  await page.goto('/my-global-profile');

  await expect(page.getByRole('heading', { name: 'Global Athlete Profile' })).toBeVisible();
  await expect(page.getByText(world.users.athlete.name).first()).toBeVisible();
  await expect(page.getByText('Link type: athlete claimed')).toBeVisible();

  // Cross-organization linking, then measurement sharing
  const linking = page.getByRole('switch').first();
  const sharing = page.getByRole('switch').last();
  await expect(sharing).toBeChecked();
  await sharing.click();
  await expect(sharing).not.toBeChecked();

  await expect(linking).toBeChecked();
  await linking.click();
  await page.getByRole('alertdialog').getByRole('button', { name: /Disable/ }).click();
  await expect(linking).not.toBeChecked();

  await page.reload();
  await expect(linking).not.toBeChecked();
  await expect(sharing).not.toBeChecked();
});

test('an account without a global profile is told how to get one', async ({ page }) => {
  await world.signIn(page, 'coach');
  await page.goto('/my-global-profile');
  await expect(page.getByRole('heading', { name: 'No Global Profile Yet' })).toBeVisible();
});
