import { createHash, randomBytes } from 'crypto';
import { test, expect, type Page } from '@playwright/test';
import bcrypt from 'bcrypt';
import postgres from 'postgres';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * EVALUATION REQUESTS E2E Tests (AM-FEAT-038)
 *
 * The admin fills in what a family is shown after a request, the coach publishes a slot by request, a family without an
 * account asks for it and confirms with the emailed link, and sees the next step. The coach approves the request, which
 * takes the slot, and marks it paid, which books a new, paused athlete. In the second test the coach invites the family.
 *
 * Needs DATABASE_URL of the database the app under test uses (the test saves the request with a link it
 * knows), and an app WITHOUT email credentials. The default E2E user must be a site admin. Run locally until the E2E
 * suite is green (#490). SCREENSHOTS=1 also writes the pictures in screenshots/.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const DATABASE_URL = process.env.DATABASE_URL;
const PASSWORD = 'CoachPassword1!';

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

test('a family without an account requests an evaluation, and the coach approves it and marks it paid', async ({ page, browser }) => {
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
    await card.getByLabel('Hours to pay').fill('48');
    await expect(card.getByRole('switch', { name: 'Ask about injuries' })).toBeChecked();
    await card.getByRole('button', { name: 'Save session settings' }).click();
    await expect(page.getByText('Session settings saved', { exact: true }).first()).toBeVisible();
    await page.reload();
    await expect(card.getByLabel('Message after a request')).toHaveValue('Next, fill in our application.\nIt takes 5 minutes.');
    await expect(card.getByLabel('Hours to pay')).toHaveValue('48');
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
    await sql`UPDATE session_settings SET evaluation_asks_injury = false WHERE organization_id = ${org.id}`;
    await family.reload();
    await expect(family.getByLabel('Phone')).toBeVisible();
    await expect(family.getByText(/injured/)).toHaveCount(0);
    await sql`UPDATE session_settings SET evaluation_asks_injury = true WHERE organization_id = ${org.id}`;
    await family.reload();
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
    const requests = () => sql`SELECT status, athlete_id FROM evaluation_requests WHERE contact_email = ${email}`;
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

    // A request holds nothing; an approved one takes the slot
    await family.goto(`${BASE_URL}/schedule/${slug}`);
    await expect(family.getByRole('listitem').filter({ hasText: 'Evaluation' })).toContainText('Open');
    const username = `coach_${tag}`;
    const [{ id: coachId }] = await sql`INSERT INTO users (username, first_name, last_name, full_name, emails, birth_date, password, is_active, is_email_verified)
      VALUES (${username}, 'Test', 'Coach', 'Test Coach', ${[`${username}@example.com`]}, '1985-01-01', ${await bcrypt.hash(PASSWORD, 10)}, true, true) RETURNING id`;
    await sql`INSERT INTO user_organizations (user_id, organization_id, role) VALUES (${coachId}, ${org.id}, 'coach')`;
    const coachContext = await browser.newContext({ storageState: { cookies: [], origins: [] }, timezoneId: 'America/Chicago' });
    const coach = await coachContext.newPage();
    await coach.addInitScript((id) => localStorage.setItem(`onboarding_seen_${id}`, 'true'), coachId);
    expect((await coach.request.post(`${BASE_URL}/api/auth/login`, { data: { username, password: PASSWORD } })).ok()).toBeTruthy();
    await coach.goto(`${BASE_URL}/sessions?week=${sessionDate}`);
    await expect(coach.getByRole('link', { name: '1 request' })).toBeVisible();
    await shoot(coach, 'sessions');
    await coach.getByRole('link', { name: '1 request' }).click();
    await expect(coach).toHaveURL(`${BASE_URL}/sessions/requests`);
    const request = coach.getByRole('listitem').filter({ hasText: 'Sam Lee' });
    await expect(request).toContainText(email);
    await expect(request).toContainText('Call first');
    await shoot(coach, 'requests');
    await request.getByRole('button', { name: 'Approve' }).click();
    await expect(coach.getByRole('dialog')).toContainText('48 hours to pay');
    await coach.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(request).toContainText('Waiting for payment');
    await expect(request).toContainText('Held until');
    expect((await requests())[0]).toMatchObject({ status: 'awaiting_payment', athlete_id: null });
    await family.reload();
    await expect(family.getByRole('listitem').filter({ hasText: 'Evaluation' })).toContainText('Unavailable');
    await family.goto(`${BASE_URL}/schedule/${slug}/request/${sessionId}`);
    await expect(family.getByText('This time is no longer available.')).toBeVisible();
    await shoot(family, 'unavailable');
    await family.goto(`${BASE_URL}/confirm-request?token=${'a'.repeat(64)}`);
    await expect(family.getByRole('heading', { name: 'This link does not work' })).toBeVisible();
    await context.close();

    // The payment came in after the 72 hours, and nobody else took the place
    await sql`UPDATE evaluation_requests SET hold_until = now() - interval '1 hour' WHERE contact_email = ${email}`;
    await coach.reload();
    await expect(request).toContainText('The time for this family is over');
    await shoot(coach, 'late');
    await request.getByRole('button', { name: 'Mark paid or waived' }).click();
    const dialog = coach.getByRole('dialog');
    await dialog.getByRole('radio', { name: 'Paid' }).click();
    await dialog.getByRole('radio', { name: 'New athlete: Sam Lee' }).click();
    await shoot(coach, 'mark-paid');
    await dialog.getByRole('button', { name: 'Book the evaluation' }).click();
    await expect(coach.getByText('Evaluation booked', { exact: true }).first()).toBeVisible();
    await expect(request).toContainText('Booked');
    await shoot(coach, 'booked');
    const [athlete] = await sql`SELECT u.parent_email, u.is_active, s.paused_at, b.status FROM evaluation_requests r JOIN users u ON u.id = r.athlete_id
      JOIN session_athlete_settings s ON s.athlete_id = u.id JOIN session_bookings b ON b.athlete_id = u.id WHERE r.contact_email = ${email}`;
    expect(athlete).toMatchObject({ parent_email: email, is_active: false, paused_at: expect.any(Date), status: 'active' });
    await coach.goto(`${BASE_URL}/sessions/${sessionId}`);
    await expect(coach.getByRole('listitem').filter({ hasText: 'Sam Lee' })).toContainText('Paused');

    // What the cleanup job leaves of a paid request without parental consent
    await sql`INSERT INTO evaluation_refund_checks (organization_id, contact_email, payment, marked_at) VALUES (${org.id}, 'refund@example.com', 'paid', now())`;
    await coach.goto(`${BASE_URL}/sessions/requests`);
    const refunds = coach.getByRole('region', { name: 'Refunds to check' });
    await expect(refunds).toContainText('refund@example.com');
    await shoot(coach, 'refunds');
    await refunds.getByRole('button', { name: /Dismiss/ }).click();
    await coach.getByRole('dialog').getByRole('button', { name: 'Dismiss' }).click();
    await expect(refunds).toHaveCount(0);
    expect([...await sql`SELECT 1 FROM evaluation_refund_checks WHERE organization_id = ${org.id}`]).toEqual([]);
    await coachContext.close();
  } finally {
    await sql`UPDATE organizations SET is_active = false WHERE id = ${org.id}`;
    await sql.end();
  }
});

test('a coach invites a family to a slot, and it is booked when they accept', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const sql = postgres(DATABASE_URL!, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL!) ? false : 'require' });
  await loginAsDefaultUser(page);
  const tag = Date.now().toString(36);
  const created = await page.request.post(`${BASE_URL}/api/organizations`, { data: { name: `Invite Club ${tag}` } });
  test.skip(created.status() === 403, 'The default E2E user is not a site admin');
  expect(created.ok(), await created.text()).toBeTruthy();
  const org = await created.json();

  try {
    const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
    const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await (await page.request.get(settingsUrl)).json();
    const on = await page.request.put(settingsUrl, { data: { ...original, sessionsEnabled: true, timeZone: 'America/Chicago', messageAfterApproval: 'See you soon.', paymentUrl: 'https://example.com/pay' } });
    expect(on.ok(), await on.text()).toBeTruthy();
    const location = await page.request.post(`${BASE_URL}/api/organizations/${org.id}/session-locations`, { data: { publicArea: 'Austin', address: '1 Track Rd, Austin, TX', mapUrl: null } });
    expect(location.ok(), await location.text()).toBeTruthy();
    const locationId = (await location.json()).id;
    const sessionDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const makeSlot = async (startTime: string, endTime: string) => {
      const slot = await page.request.post(`${BASE_URL}/api/organizations/${org.id}/sessions`, {
        data: { name: 'Evaluation', focus: null, ageGroup: 'youth', locationId, sessionDate, startTime, endTime, spots: 1, bookingMode: 'request', hidden: false, weeks: 1, publish: true },
      });
      expect(slot.ok(), await slot.text()).toBeTruthy();
      return (await slot.json())[0].id as string;
    };
    const [free, paid, again] = [await makeSlot('17:00', '18:05'), await makeSlot('19:00', '20:05'), await makeSlot('21:00', '22:05')];

    // The coach
    const username = `coach_${tag}`;
    const [{ id: coachId }] = await sql`INSERT INTO users (username, first_name, last_name, full_name, emails, birth_date, password, is_active, is_email_verified)
      VALUES (${username}, 'Test', 'Coach', 'Test Coach', ${[`${username}@example.com`]}, '1985-01-01', ${await bcrypt.hash(PASSWORD, 10)}, true, true) RETURNING id`;
    await sql`INSERT INTO user_organizations (user_id, organization_id, role) VALUES (${coachId}, ${org.id}, 'coach')`;
    const coachContext = await browser.newContext({ storageState: { cookies: [], origins: [] }, timezoneId: 'America/Chicago' });
    const coach = await coachContext.newPage();
    await coach.addInitScript((id) => localStorage.setItem(`onboarding_seen_${id}`, 'true'), coachId);
    expect((await coach.request.post(`${BASE_URL}/api/auth/login`, { data: { username, password: PASSWORD } })).ok()).toBeTruthy();
    await coach.goto(`${BASE_URL}/sessions/${free}`);
    await coach.getByRole('button', { name: 'Invite a family' }).click();
    const dialog = coach.getByRole('dialog');
    const email = `pat_${tag}@example.com`;
    await dialog.getByLabel("Parent's first name").fill('Pat');
    await dialog.getByLabel("Parent's last name").fill('Lee');
    await dialog.getByLabel("Parent's email").fill(email);
    await dialog.getByLabel("Athlete's first name").fill('Sam');
    await dialog.getByLabel("Athlete's last name").fill('Lee');
    await dialog.getByLabel("Athlete's date of birth").fill('2012-03-01');
    await dialog.getByRole('radio', { name: /Nothing/ }).click();
    await shoot(coach, 'invite-dialog');
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    // Without email credentials the app sends none, keeps nothing and says so
    await expect(dialog.getByRole('alert')).toContainText('The email could not be sent');
    const invitations = () => sql`SELECT status, athlete_id FROM evaluation_requests WHERE contact_email = ${email} ORDER BY created_at`;
    expect(await invitations()).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Close' }).first().click();

    // The invitation as the app saves it, with a link the test knows
    const invite = async (sessionId: string, payment: 'waived' | null) => {
      const token = randomBytes(32).toString('hex');
      await sql`INSERT INTO evaluation_requests (organization_id, session_id, status, invitation, invited_by, payment, parent_first_name, parent_last_name, contact_email, athlete_first_name, athlete_last_name, birth_date, confirm_token_hash)
        VALUES (${org.id}, ${sessionId}, 'invited', true, ${coachId}, ${payment}, 'Pat', 'Lee', ${email}, 'Sam', 'Lee', '2012-03-01', ${createHash('sha256').update(token).digest('hex')})`;
      return `${BASE_URL}/accept-evaluation?token=${token}`;
    };
    const [freeLink, paidLink] = [await invite(free, 'waived'), await invite(paid, null)];
    await coach.goto(`${BASE_URL}/sessions/requests`);
    const items = coach.getByRole('listitem').filter({ hasText: 'Sam Lee' });
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText('Can be accepted until');
    await shoot(coach, 'invited');

    // The family accepts, signed out
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, timezoneId: 'America/Chicago' });
    const family = await context.newPage();
    await family.goto(freeLink);
    await expect(family.getByText('There is nothing to pay.')).toBeVisible();
    expect((await invitations()).map((r) => r.status)).toEqual(['invited', 'invited']); // opening the link accepts nothing
    await shoot(family, 'invitation');
    await family.getByRole('button', { name: 'Accept the invitation' }).click();
    await expect(family.getByRole('heading', { name: 'Your evaluation is booked' })).toBeVisible();
    await shoot(family, 'invitation-booked');
    const [athlete] = await sql`SELECT u.parent_email, u.is_active, s.paused_at, b.status, b.session_id FROM evaluation_requests r JOIN users u ON u.id = r.athlete_id
      JOIN session_athlete_settings s ON s.athlete_id = u.id JOIN session_bookings b ON b.athlete_id = u.id WHERE r.contact_email = ${email}`;
    expect(athlete).toMatchObject({ parent_email: email, is_active: false, paused_at: expect.any(Date), status: 'active', session_id: free });
    await family.goto(paidLink);
    await family.getByRole('button', { name: 'Accept the invitation' }).click();
    await expect(family.getByRole('heading', { name: 'Invitation accepted' })).toBeVisible();
    await expect(family.getByRole('link', { name: 'Pay for the evaluation' })).toHaveAttribute('href', 'https://example.com/pay');
    await shoot(family, 'invitation-payment');
    // The child is a member now, so another invitation with nothing to pay makes no second account: the coach chooses.
    // The family also said "Not sure" about an injury in an earlier request, so the coach calls first.
    await sql`INSERT INTO evaluation_requests (organization_id, session_id, status, parent_first_name, parent_last_name, contact_email, contact_phone, athlete_first_name, athlete_last_name, birth_date, sport, injury_answer, confirm_token_hash, confirmed_at, closed_at)
      VALUES (${org.id}, ${paid}, 'declined', 'Pat', 'Lee', ${email}, '512-555-0100', 'Sam', 'Lee', '2012-03-01', 'Soccer', 'not_sure', ${randomBytes(32).toString('hex')}, now(), now())`;
    await family.goto(await invite(again, 'waived'));
    await family.getByRole('button', { name: 'Accept the invitation' }).click();
    await expect(family.getByText(/It is booked once Invite Club .* confirms it/)).toBeVisible();
    await shoot(family, 'invitation-waits');
    await context.close();

    await coach.goto(`${BASE_URL}/sessions/${free}`);
    await expect(coach.getByRole('listitem').filter({ hasText: 'Sam Lee' })).toContainText('Paused');
    await coach.goto(`${BASE_URL}/sessions/requests`);
    await expect(coach.getByRole('button', { name: 'Mark paid or waived' })).toHaveCount(1);
    const waiting = coach.getByRole('listitem').filter({ has: coach.getByRole('button', { name: 'Choose the athlete' }) });
    for (const text of ['Call first', 'injured or may not be cleared', 'A member may be the same athlete']) await expect(waiting).toContainText(text);
    await shoot(coach, 'call-first');
    await coach.getByRole('button', { name: 'Choose the athlete' }).click();
    await dialog.getByRole('radio', { name: /Member: Sam Lee/ }).click();
    await shoot(coach, 'choose-athlete');
    await dialog.getByRole('button', { name: 'Book the evaluation' }).click();
    await dialog.getByRole('button', { name: 'Book anyway' }).click(); // the athlete is paused
    await expect(coach.getByText('Evaluation booked', { exact: true }).first()).toBeVisible();
    expect(await sql`SELECT count(DISTINCT athlete_id)::int AS athletes, count(*)::int AS booked FROM evaluation_requests WHERE contact_email = ${email} AND status = 'booked'`).toMatchObject([{ athletes: 1, booked: 2 }]);
    await coachContext.close();
  } finally {
    await sql`UPDATE organizations SET is_active = false WHERE id = ${org.id}`;
    await sql.end();
  }
});
