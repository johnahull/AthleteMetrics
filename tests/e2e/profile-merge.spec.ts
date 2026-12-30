import { test, expect, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { createWorld, type World } from './helpers/world';

/** Org admins merge two athlete profiles from the athletes list. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Profile merge', { athletes: 5 });
  const [, , , dana, eve] = world.athletes;
  const sql = connect();
  try {
    // Two different Google accounts block a merge
    await sql`UPDATE users SET google_id = ${`g1-${world.tag}`} WHERE id = ${dana.id}`;
    await sql`UPDATE users SET google_id = ${`g2-${world.tag}`} WHERE id = ${eve.id}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(() => world?.remove());

const select = (page: Page, athlete: { id: string }) => page.getByTestId(`checkbox-athlete-${athlete.id}`).click();
const mergeButton = (page: Page) => page.getByTestId('button-merge-profiles');
const next = (page: Page) => page.getByTestId('wizard-next-button');

test('a coach is not offered to merge', async ({ page }) => {
  const [, bea, cleo] = world.athletes;
  await world.signIn(page, 'coach');
  await page.goto('/athletes');
  await select(page, bea);
  await select(page, cleo);

  await expect(page.getByTestId('button-clear-selection')).toBeVisible();
  await expect(mergeButton(page)).toHaveCount(0);
});

test('different sign-in accounts block the merge', async ({ page }) => {
  const [, , , dana, eve] = world.athletes;
  await world.signIn(page, 'org_admin');
  await page.goto('/athletes');
  await select(page, dana);
  await select(page, eve);
  await mergeButton(page).click();
  await next(page).click();

  await expect(page.getByRole('dialog').getByText('Merge Blocked')).toBeVisible();
  await expect(next(page)).toBeDisabled();
});

test('an org admin merges one profile into another', async ({ page }) => {
  const [, bea, cleo] = world.athletes;
  await world.signIn(page, 'org_admin');
  await page.goto('/athletes');

  await select(page, bea);
  await expect(mergeButton(page)).toHaveCount(0);
  await select(page, cleo);
  await mergeButton(page).click();

  const source = page.getByTestId('source-profile-name');
  await expect(source).toContainText(bea.name);
  await page.getByTestId('swap-profiles-button').click();
  await expect(source).toContainText(cleo.name);
  await page.getByTestId('swap-profiles-button').click();

  // A failing preview is reported and leaves the wizard usable
  await page.route('**/merge-profiles/preview', (route) => route.fulfill({ status: 500, json: { message: 'Boom' } }));
  await next(page).click();
  await expect(page.getByText('Preview Failed', { exact: true })).toBeVisible();
  await expect(page.getByTestId('wizard-step-indicator')).toHaveText('Step 1 of 3');
  await page.unroute('**/merge-profiles/preview');

  await next(page).click();
  await expect(page.getByText('Ready to Merge')).toBeVisible();
  await next(page).click();

  const confirm = page.getByTestId('confirm-merge-button');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('confirm-merge-input').fill('WRONG');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('confirm-merge-input').fill('MERGE');
  await confirm.click();

  await expect(page.getByText('Profiles Merged Successfully', { exact: true })).toBeVisible();
  await expect(page.getByTestId(`checkbox-athlete-${bea.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`checkbox-athlete-${cleo.id}`)).toBeVisible();

  // Cleo keeps both athletes' six results each
  const sql = connect();
  try {
    const [row] = await sql<Array<{ count: number }>>`SELECT count(*)::int AS count FROM measurements WHERE user_id = ${cleo.id}`;
    expect(row.count).toBeGreaterThan(6);
  } finally {
    await sql.end();
  }
});
