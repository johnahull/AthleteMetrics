import { test, expect } from '@playwright/test';
import { createEventsWorld, insertEvent } from './helpers/events';
import type { World } from './helpers/world';

/** Coaches create, list, freeze and delete events. */

let world: World;

test.beforeAll(async () => {
  world = await createEventsWorld('Event CRUD');
});

test.afterAll(() => world?.remove());

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

test('a coach publishes a new event and finds it in the list', async ({ page }) => {
  const name = `Combine ${world.tag}`;
  await page.goto('/events');
  await page.getByTestId('create-event-button').click();
  await expect(page.getByRole('heading', { name: 'Create New Event' })).toBeVisible();

  await page.getByLabel('Event Name *').fill(name);
  await page.getByLabel('Location').fill('North Gym');
  await page.getByLabel('Start Date *').fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10));
  for (let step = 1; step < 4; step++) await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Publish Event' }).click();

  await expect(page).toHaveURL(/\/events\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByText('North Gym').first()).toBeVisible();
  await expect(page.getByText(/Code:/).first()).toBeVisible();
  for (const tab of ['overview', 'registrations', 'checkin', 'metrics', 'results', 'settings']) {
    await expect(page.getByTestId(`tab-${tab}`)).toBeVisible();
  }

  await page.goto('/events');
  await page.getByTestId('tab-upcoming').click();
  await expect(page.getByRole('tabpanel').getByText(name)).toBeVisible();
});

test('the list separates drafts, upcoming and past events', async ({ page }) => {
  const draft = await insertEvent(world, { name: 'Draft', status: 'draft' });
  const upcoming = await insertEvent(world, { name: 'Upcoming' });
  const past = await insertEvent(world, { name: 'Past', days: -30, status: 'completed' });
  await page.goto('/events');

  for (const [tab, shown, hidden] of [['drafts', draft, upcoming], ['upcoming', upcoming, past], ['past', past, draft]] as const) {
    await page.getByTestId(`tab-${tab}`).click();
    await expect(page.getByRole('tabpanel').getByText(shown.name)).toBeVisible();
    await expect(page.getByRole('tabpanel').getByText(hidden.name)).toHaveCount(0);
  }
});

test('a frozen event cannot be deleted until it is unfrozen', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Freeze me' });
  await world.signIn(page, 'org_admin');
  await page.goto(`/events/${event.id}`);

  await page.getByRole('button', { name: 'Freeze', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unfreeze' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete Event' })).toBeDisabled();
  await page.getByRole('button', { name: 'Unfreeze' }).click();
  await expect(page.getByRole('button', { name: 'Delete Event' })).toBeEnabled();
});

test('deleting an event asks first', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Delete me' });
  await world.signIn(page, 'org_admin');
  await page.goto(`/events/${event.id}`);

  await page.getByRole('button', { name: 'Delete Event' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Registrations, invitations and the metric set are deleted');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { level: 1, name: event.name })).toBeVisible();

  await page.getByRole('button', { name: 'Delete Event' }).click();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL(/\/events$/);
  expect((await page.request.get(`/api/events/${event.id}`)).status()).toBe(404);
});
