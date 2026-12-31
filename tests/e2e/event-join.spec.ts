import { randomBytes } from 'crypto';
import { test, expect } from '@playwright/test';
import { createEventsWorld, insertEvent, insertRegistration } from './helpers/events';
import { connect } from './helpers/organization';
import type { World } from './helpers/world';

/** Joining an event: by its code, or from an invitation link. */

let world: World;

test.beforeAll(async () => {
  world = await createEventsWorld('Event join');
});

test.afterAll(() => world?.remove());

async function invite(eventId: string, days: number) {
  const token = randomBytes(32).toString('hex');
  const sql = connect();
  try {
    await sql`
      INSERT INTO event_invitations (event_id, user_id, token, invited_by, expires_at)
      VALUES (${eventId}, ${world.users.athlete.id}, ${token}, ${world.users.coach.id}, now() + ${days} * interval '1 day')`;
  } finally {
    await sql.end();
  }
  return token;
}

test('an athlete looks an event up by code and registers', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Open day', location: 'North Gym', max: 5 });
  await world.signIn(page, 'athlete');
  await page.goto('/my-events');
  await page.getByRole('link', { name: 'Find Events' }).click();

  await page.getByLabel('Event Code').fill('NOPE0000');
  await page.getByRole('button', { name: 'Look Up Event' }).click();
  await expect(page.getByRole('heading', { name: 'Event Not Found' })).toBeVisible();
  await page.getByRole('button', { name: 'Try Another Code' }).click();

  await page.getByLabel('Event Code').fill(event.code.toLowerCase());
  await page.getByRole('button', { name: 'Look Up Event' }).click();
  await expect(page.getByText(event.name)).toBeVisible();
  await expect(page.getByText('North Gym')).toBeVisible();

  const register = page.getByRole('button', { name: 'Register for Event' });
  await expect(register).toBeDisabled();
  await page.getByLabel(/Notes for organizer/).fill('Coming late');
  await page.getByRole('checkbox').check();
  await register.click();
  await expect(page.getByRole('heading', { name: "You're Registered!" })).toBeVisible();
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible();
});

test('registering for a full event puts the athlete on the waitlist', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Full day', max: 1 });
  await insertRegistration(event.id, world.athletes[1] as { id: string; name: string });
  await world.signIn(page, 'athlete');
  await page.goto(`/events/join/${event.code}`);

  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Register for Event' }).click();
  await expect(page.getByRole('heading', { name: "You're Registered!" })).toBeVisible();
  const sql = connect();
  try {
    const [row] = await sql`SELECT status FROM event_registrations WHERE event_id = ${event.id} AND user_id = ${world.users.athlete.id}`;
    expect(row.status).toBe('waitlisted');
  } finally {
    await sql.end();
  }
});

test('an invited athlete accepts, and bad or expired links are refused', async ({ page }) => {
  const event = await insertEvent(world, { name: 'Invite only', mode: 'invitation_only' });
  const expired = await invite((await insertEvent(world, { name: 'Old invite' })).id, -1);
  const token = await invite(event.id, 7);
  await world.signIn(page, 'athlete');

  await page.goto(`/events/invite/${'0'.repeat(64)}`);
  await expect(page.getByRole('heading', { name: 'Invalid Invitation' })).toBeVisible();

  await page.goto(`/events/invite/${expired}`);
  await expect(page.getByRole('heading', { name: /Expired|Invalid Invitation/i })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept Invitation' })).toHaveCount(0);

  await page.goto(`/events/invite/${token}`);
  await expect(page.getByText(event.name)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
  await page.getByRole('button', { name: 'Accept Invitation' }).click();
  await expect(page.getByRole('heading', { name: "You're Registered!" })).toBeVisible();
});
