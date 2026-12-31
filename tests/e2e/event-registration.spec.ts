import { test, expect } from '@playwright/test';
import { createEventsWorld, insertEvent, insertRegistration } from './helpers/events';
import type { World } from './helpers/world';

/** Coaches approve and decline registrations; athletes see theirs under My Events. */

let world: World;

test.beforeAll(async () => {
  world = await createEventsWorld('Event registration');
});

test.afterAll(() => world?.remove());

const person = (i: number) => world.athletes[i] as { id: string; name: string };

test('a coach approves one registration and declines another', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Tryout', mode: 'request_approval' });
  await world.signIn(page, 'coach');
  await page.goto(`/events/${event.id}`);
  await page.getByTestId('tab-registrations').click();
  await expect(page.getByText('No registrations yet')).toBeVisible();

  await insertRegistration(event.id, person(0), 'pending');
  await insertRegistration(event.id, person(1), 'pending');
  await page.reload();
  await expect(page.getByTestId('tab-registrations')).toContainText('(2)');
  await page.getByTestId('tab-registrations').click();

  const row = (name: string) => page.getByRole('tabpanel').locator('div').filter({ hasText: name }).filter({ has: page.getByText(/^(pending|approved|declined)$/) }).last();
  await row(person(0).name).getByRole('button', { name: 'Approve' }).click();
  await expect(row(person(0).name).getByText('approved', { exact: true })).toBeVisible();

  await row(person(1).name).getByRole('button', { name: 'Decline' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByPlaceholder('Reason for declining (optional)').fill('Full group');
  await dialog.getByRole('button', { name: 'Decline Registration' }).click();
  await expect(page.getByTestId('tab-registrations')).toContainText('(1)');
  await expect(page.getByRole('tabpanel').getByRole('button', { name: 'Approve' })).toHaveCount(0);
});

test('an athlete sees upcoming and past events, and opens one', async ({ page }) => {
  const upcoming = await insertEvent(world, { name: 'Next meet' });
  const past = await insertEvent(world, { name: 'Last meet', days: -30, status: 'completed' });
  await insertRegistration(upcoming.id, person(0), 'pending');
  await insertRegistration(past.id, person(0));
  await world.signIn(page, 'athlete');
  await page.goto('/my-events');

  await expect(page.getByRole('heading', { level: 1, name: 'My Events' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Upcoming|Pending/ }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /Past/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: upcoming.name })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: past.name })).toBeVisible();
  await expect(page.getByText(/pending/i).first()).toBeVisible();

  await page.locator(`a[href="/events/${upcoming.id}"]`).click();
  await expect(page.getByRole('heading', { level: 1, name: upcoming.name })).toBeVisible();
  await expect(page.getByText('Your Registration')).toBeVisible();
  await expect(page.getByTestId('tab-registrations')).toHaveCount(0);
});

test('an athlete with no events is pointed to joining one', async ({ page }) => {
  // The coach account never registers
  await world.signIn(page, 'coach');
  await page.goto('/my-events');
  await expect(page.getByRole('heading', { name: 'No Events Yet' })).toBeVisible();
  await page.getByRole('link', { name: /Join|Find/ }).last().click();
  await expect(page).toHaveURL(/\/events\/join/);
});
