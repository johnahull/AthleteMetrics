import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';

/** Coach analytics: many athletes over time as a violin chart, drawn for the measurement days the coach picks. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Violin chart', { athletes: 4 });
});

test.afterAll(() => world?.remove());

test('a coach draws the time-series violin chart for chosen dates', async ({ page }) => {
  await world.signIn(page, 'coach');
  await page.goto('/coach-analytics');

  await page.getByRole('tab', { name: 'Multi-Athlete' }).click();
  await page.getByRole('button', { name: /^Trends/ }).click();
  await page.getByRole('combobox').filter({ hasText: /Box|Line|Violin/ }).click();
  await page.getByRole('option', { name: 'Time-Series Violin' }).click();
  await expect(page.getByRole('heading', { name: 'No Dates Selected' })).toBeVisible();

  await page.getByRole('button', { name: 'Select Dates' }).click();
  await expect(page.getByRole('heading', { name: 'Select Measurement Dates (0/10)' })).toBeVisible();
  await page.getByRole('button', { name: 'Select All' }).click();
  // Every athlete was measured on the same three days
  await expect(page.getByRole('heading', { name: 'Select Measurement Dates (3/10)' })).toBeVisible();
  await expect(page.getByText('4 athletes')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'No Dates Selected' })).toHaveCount(0);
  await expect(page.locator('canvas').first()).toBeVisible();

  await page.getByRole('button', { name: 'Collapse' }).click();
  await expect(page.getByRole('button', { name: 'Manage Dates' })).toBeVisible();
  await page.getByRole('button', { name: 'Manage Dates' }).click();
  await page.getByRole('button', { name: 'Clear All' }).click();
  await expect(page.getByRole('heading', { name: 'No Dates Selected' })).toBeVisible();
});
