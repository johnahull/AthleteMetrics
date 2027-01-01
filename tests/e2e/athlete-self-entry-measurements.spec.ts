import { test, expect } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';

/** An athlete's own measurements: add, find in the history, correct and remove; coach entries are read only. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Self entry', { athletes: 2 });
});

test.afterAll(async () => {
  await world.remove();
});

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'athlete');
});

test('athlete adds a measurement, then edits and deletes it', async ({ page }) => {
  await page.goto('/my-measurements/add');
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page).toHaveURL(/\/my-measurements\/add$/);

  await page.getByRole('combobox', { name: 'Metric' }).click();
  await page.getByRole('option', { name: /^Vertical Jump/ }).click();
  await page.getByLabel(/^Value/).fill('28.5');
  await page.getByLabel('Notes (optional)').fill(`own ${world.tag}`);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page).toHaveURL(/\/my-measurements$/);

  // Coach entries of the world are verified, so the only editable row is the new one
  const row = page.getByRole('row').filter({ hasText: '28.5' });
  await expect(row).toContainText('Self-entered');

  await row.getByRole('button', { name: /^Edit / }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit Measurement' });
  await dialog.getByLabel(/^Value/).fill('29.5');
  await dialog.getByRole('button', { name: /save/i }).click();
  await expect(dialog).toBeHidden();
  const edited = page.getByRole('row').filter({ hasText: '29.5' });
  await expect(edited).toContainText('Self-entered');

  await edited.getByRole('button', { name: /^Delete / }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(edited).toBeVisible();
  await edited.getByRole('button', { name: /^Delete / }).click();
  await confirm.getByRole('button', { name: /delete/i }).click();
  await expect(edited).toHaveCount(0);
});

test('history holds only own, read-only official results, with filters and views', async ({ page }) => {
  await page.goto('/my-measurements');
  const rows = page.getByRole('row').filter({ hasText: 'Official' });
  // Three fly times and three jumps of this athlete; the team mate has as many
  await expect(rows).toHaveCount(6);
  await expect(page.getByRole('button', { name: /^(Edit|Delete) / })).toHaveCount(0);

  await page.getByRole('combobox', { name: 'Filter by metric' }).click();
  await page.getByRole('option', { name: 'Vertical Jump' }).click();
  await expect(rows).toHaveCount(3);

  await page.getByRole('combobox', { name: 'Filter by status' }).click();
  await page.getByRole('option', { name: 'Self-entered only' }).click();
  await expect(rows).toHaveCount(0);

  await page.getByRole('combobox', { name: 'Filter by status' }).click();
  await page.getByRole('option', { name: 'All measurements' }).click();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await expect(page.getByTestId('measurement-timeline').getByTestId(/^measurement-card-/)).toHaveCount(3);
});

// After the read-only history test: it counts this athlete's rows
test('athlete saves and sees a third decimal', async ({ page }) => {
  for (const [metric, value] of [['10-Yard Fly, 20 yd run-in', '0.183'], ['Vertical Jump', '28.125']]) {
    await page.goto('/my-measurements/add');
    await page.getByRole('combobox', { name: 'Metric' }).click();
    await page.getByRole('option', { name: new RegExp(`^${metric}`) }).click();
    await page.getByLabel(/^Value/).fill(value);
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page).toHaveURL(/\/my-measurements$/);
    await expect(page.getByRole('row').filter({ hasText: value })).toContainText('Self-entered');
  }
});

test("athlete cannot change a team mate's measurement", async ({ page }) => {
  await world.signIn(page, 'coach');
  const [other] = await api<Array<{ id: string; value: string }>>(
    page, 'get', `/api/measurements?athleteId=${world.athletes[1].id}&organizationId=${world.org.id}`);
  await page.context().clearCookies();
  await world.signIn(page, 'athlete');

  const put = await page.request.put(`/api/measurements/${other.id}`, { data: { value: 99 } });
  const del = await page.request.delete(`/api/measurements/${other.id}`);
  for (const response of [put, del]) expect([403, 404]).toContain(response.status());
});
