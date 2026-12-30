import { test, expect } from '@playwright/test';
import { createEventsWorld, insertEvent } from './helpers/events';
import type { World } from './helpers/world';

/** An event's tests, result publishing and freeze protection. Typing results in is in event-data-entry-grid. */

let world: World;

test.beforeAll(async () => {
  world = await createEventsWorld('Event results');
});

test.afterAll(() => world?.remove());

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

test('a coach adds a test to the event and requires it', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Testing day' });
  await page.goto(`/events/${event.id}/data-entry`);
  await expect(page.getByRole('heading', { name: 'No Metrics Configured' })).toBeVisible();

  await page.goto(`/events/${event.id}`);
  await page.getByTestId('tab-metrics').click();
  await expect(page.getByText('No metrics configured')).toBeVisible();
  await page.getByRole('tabpanel').getByRole('combobox').click();
  await page.getByRole('option', { name: /Vertical Jump/ }).click();
  await page.getByRole('button', { name: /Add/ }).click();

  const required = page.getByRole('tabpanel').getByRole('switch');
  await expect(required).not.toBeChecked();
  await required.click();
  await expect(required).toBeChecked();
  await page.reload();
  await page.getByTestId('tab-metrics').click();
  await expect(page.getByRole('tabpanel').getByText('Vertical Jump')).toBeVisible();
  await expect(required).toBeChecked();

  await page.goto(`/events/${event.id}/data-entry`);
  await expect(page.getByRole('heading', { name: 'No Athletes Ready' })).toBeVisible();
});

test('a coach publishes, unpublishes and changes who sees results', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Publish day' });
  await page.goto(`/events/${event.id}`);
  await page.getByTestId('tab-results').click();

  await page.getByRole('button', { name: 'Publish Results' }).click();
  await expect(page.getByRole('button', { name: 'Unpublish' })).toBeVisible();
  await page.getByRole('button', { name: 'Unpublish' }).click();
  await expect(page.getByRole('button', { name: 'Publish Results' })).toBeVisible();

  const mode = page.getByRole('tabpanel').getByRole('combobox');
  await mode.click();
  await page.getByRole('option', { name: /Immediate/ }).click();
  await expect(mode).toContainText('Immediate');
  await page.reload();
  await page.getByTestId('tab-results').click();
  await expect(mode).toContainText('Immediate');

  await page.getByRole('link', { name: 'Enter Data' }).click();
  await expect(page).toHaveURL(new RegExp(`/events/${event.id}/data-entry`));
});

test('a frozen event cannot be published or take results', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Frozen day' });
  await world.signIn(page, 'org_admin');
  await page.goto(`/events/${event.id}`);
  await page.getByRole('button', { name: 'Freeze', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unfreeze' })).toBeVisible();
  await page.getByTestId('tab-results').click();

  await expect(page.getByRole('button', { name: 'Enter Data' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Publish Results' })).toHaveCount(0);
  await expect(page.getByRole('tabpanel').getByRole('combobox')).toBeDisabled();
});
