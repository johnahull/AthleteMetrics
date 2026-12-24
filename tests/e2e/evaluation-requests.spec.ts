import { createHash, randomBytes } from 'crypto';
import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * EVALUATION REQUESTS E2E Tests (AM-FEAT-038, part A)
 *
 * The admin fills in what a family is shown after a request, the coach publishes a slot by request, a family without an
 * account asks for it and confirms with the emailed link, and sees the next step.
 *
 * Needs DATABASE_URL of the database the app under test uses (the test saves the request with a link it
 * knows), and an app WITHOUT email credentials. The default E2E user must be a site admin. Run locally until the E2E
 * suite is green (#490). SCREENSHOTS=1 also writes the pictures in screenshots/.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const DATABASE_URL = process.env.DATABASE_URL;

const shoot = async (page: Page, name: string) => {
  if (!process.env.SCREENSHOTS) return;
  for (const [size, width, height] of [['desktop', 1280, 720], ['mobile', 375, 667]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} ${size} scrolls sideways`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `screenshots/am038-evaluation-${name}-${size}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
};

test.skip(!DATABASE_URL, 'DATABASE_URL is required to know the confirm link');

test('a family without an account requests an evaluation and confirms it', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const sql = postgres(DATABASE_URL!, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL!) ? false : 'require' });
  await loginAsDefaultUser(page);
  const tag = Date.now().toString(36);
  const slug = `e2e-${tag}`;
  const created = await page.request.post(`${BASE_URL}/api/organizations`, { data: { name: `Speed Club ${tag}` } });
  test.skip(created.status() === 403, 'The default E2E user is not a site admin');
  expect(created.ok(), await created.text()).toBeTruthy();
  const org = await created.json();

  try {
    // The admin's settings
    const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
    const { waiverCurrentVersion, waiverOldestAcceptedVersion, updatedAt, ...original } = await (await page.request.get(settingsUrl)).json();
    const on = await page.request.put(settingsUrl, { data: { ...original, sessionsEnabled: true, publicPageEnabled: true, publicSlug: slug, timeZone: 'America/Chicago', updatedAt } });
    expect(on.ok(), await on.text()).toBeTruthy();
    await page.goto(`${BASE_URL}/organizations/${org.id}/settings/admin`);
    const card = page.getByTestId('session-settings-card');
    await card.getByLabel('Message after a request').fill('Next, fill in our application.\nIt takes 5 minutes.');
    await card.getByLabel('Link after a request').fill('https://example.com/application');
    await card.getByLabel('Message after approval').fill('You are in. Pay to keep the time.');
    await card.getByLabel('Payment link').fill('https://example.com/pay');
    await card.getByRole('button', { name: 'Save session settings' }).click();
    await expect(page.getByText('Session settings saved', { exact: true }).first()).toBeVisible();
    await page.reload();
    await expect(card.getByLabel('Message after a request')).toHaveValue('Next, fill in our application.\nIt takes 5 minutes.');
    if (process.env.SCREENSHOTS) await card.getByRole('group', { name: 'Evaluation requests' }).screenshot({ path: 'screenshots/am038-evaluation-settings-section.png' });
    await shoot(page, 'settings');

    // The coach's slot
    const location = await page.request.post(`${BASE_URL}/api/organizations/${org.id}/session-locations`, { data: { publicArea: 'Austin', address: '1 Track Rd, Austin, TX', mapUrl: null } });
    expect(location.ok(), await location.text()).toBeTruthy();
    const sessionDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const slot = await page.request.post(`${BASE_URL}/api/organizations/${org.id}/sessions`, {
      data: {
        name: 'Evaluation', focus: null, ageGroup: 'youth', locationId: (await location.json()).id, sessionDate, startTime: '17:00', endTime: '18:05', spots: 1,
        bookingMode: 'request', hidden: false, weeks: 1, publish: true,
      },
    });
    expect(slot.ok(), await slot.text()).toBeTruthy();
    const [{ id: sessionId }] = await slot.json();
    await page.goto(`${BASE_URL}/sessions/${sessionId}/edit`);
    await expect(page.getByRole('radio', { name: /By request/ })).toBeChecked();
    await shoot(page, 'session-form');

    // The family
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, timezoneId: 'America/Chicago' });
    const family = await context.newPage();
    await family.goto(`${BASE_URL}/schedule/${slug}`);
    await expect(family.getByRole('listitem').filter({ hasText: 'Evaluation' })).toContainText('Open');
    await shoot(family, 'schedule');
    await family.getByRole('link', { name: 'Request Evaluation' }).click();
    await expect(family).toHaveURL(`${BASE_URL}/schedule/${slug}/request/${sessionId}`);
    await family.getByRole('button', { name: 'Send request' }).click();
    await expect(family.getByText('Choose who the evaluation is for')).toBeVisible();
    await family.getByRole('radio', { name: /My child/ }).click();
    await family.getByLabel('Your first name').fill('Pat');
    await family.getByLabel('Your last name').fill('Lee');
    await family.getByLabel("Athlete's first name").fill('Sam');
    await family.getByLabel("Athlete's last name").fill('Lee');
    await family.getByLabel("Athlete's date of birth").fill('2012-03-01');
    await family.getByRole('combobox', { name: 'Sport' }).click();
    await family.getByRole('option', { name: 'Soccer' }).click();
    await family.getByRole('radio', { name: 'Not sure' }).click();
    const email = `pat_${tag}@example.com`;
    await family.getByLabel('Email').fill(email);
    await family.getByLabel('Phone').fill('512-555-0100');
    await shoot(family, 'form');
    await family.getByRole('button', { name: 'Send request' }).click();
    await expect(family.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await shoot(family, 'check-email');

    // The emailed link
    const token = randomBytes(32).toString('hex');
    const requests = () => sql`SELECT status FROM evaluation_requests WHERE contact_email = ${email}`;
    // The app deletes a request whose email it could not send, and here it sends none
    await expect.poll(async () => (await requests()).length).toBe(0);
    await sql`INSERT INTO evaluation_requests (organization_id, session_id, parent_first_name, parent_last_name, contact_email, contact_phone, athlete_first_name, athlete_last_name, birth_date, sport, injury_answer, confirm_token_hash)
      VALUES (${org.id}, ${sessionId}, 'Pat', 'Lee', ${email}, '512-555-0100', 'Sam', 'Lee', '2012-03-01', 'Soccer', 'not_sure', ${createHash('sha256').update(token).digest('hex')})`;
    await family.goto(`${BASE_URL}/confirm-request?token=${token}`);
    await expect(family.getByRole('button', { name: 'Confirm the request' })).toBeVisible();
    expect((await requests())[0].status).toBe('unconfirmed'); // opening the link confirms nothing
    await shoot(family, 'confirm');
    await family.getByRole('button', { name: 'Confirm the request' }).click();
    await expect(family.getByRole('heading', { name: 'Request sent' })).toBeVisible();
    await expect(family.getByText('It takes 5 minutes.')).toBeVisible();
    await expect(family.getByRole('link', { name: 'Next step' })).toHaveAttribute('href', 'https://example.com/application');
    await expect(family.getByText(/Pay to keep/)).toHaveCount(0);
    expect((await requests())[0].status).toBe('requested');
    await shoot(family, 'confirmed');

    // A request holds nothing; a booked slot is unavailable
    const booked = await page.request.post(`${BASE_URL}/api/athletes`, { data: { firstName: 'Max', lastName: `Eval${tag}`, birthDate: '2012-04-01', emails: [], parentEmail: `max_${tag}@example.com`, status: 'active', organizationId: org.id } });
    expect(booked.ok(), await booked.text()).toBeTruthy();
    await family.goto(`${BASE_URL}/schedule/${slug}`);
    await expect(family.getByRole('listitem').filter({ hasText: 'Evaluation' })).toContainText('Open');
    await sql`INSERT INTO session_bookings (organization_id, session_id, athlete_id) VALUES (${org.id}, ${sessionId}, ${(await booked.json()).id})`;
    await family.reload();
    await expect(family.getByRole('listitem').filter({ hasText: 'Evaluation' })).toContainText('Unavailable');
    await family.goto(`${BASE_URL}/schedule/${slug}/request/${sessionId}`);
    await expect(family.getByText('This time is no longer available.')).toBeVisible();
    await shoot(family, 'unavailable');
    await family.goto(`${BASE_URL}/confirm-request?token=${'a'.repeat(64)}`);
    await expect(family.getByRole('heading', { name: 'This link does not work' })).toBeVisible();
    await context.close();
  } finally {
    await sql`UPDATE organizations SET is_active = false WHERE id = ${org.id}`;
    await sql.end();
  }
});
