import crypto from 'crypto';
import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { loginAsDefaultUser } from './helpers/auth';
import { createOwnOrganization, deactivateOrganization } from './helpers/organization';

/**
 * SESSION EMAILS E2E Tests (AM-FEAT-038 PR 8)
 *
 * A family opens the cancel link of an email signed out: opening it changes nothing, the button frees the spot, and the
 * link works once. A coach messages the roster, reads who is told by email, and cancels a session with a line for the families.
 *
 * Needs DATABASE_URL of the database the app under test uses (only the hash of a link is stored, so the test inserts its
 * own), and an app WITHOUT email credentials. The default E2E user must be a site admin. Run locally until the E2E suite
 * is green (#490). SCREENSHOTS=1 also writes the pictures in screenshots/.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const DATABASE_URL = process.env.DATABASE_URL;

const shoot = async (page: Page, name: string) => {
  if (!process.env.SCREENSHOTS) return;
  for (const [size, width, height] of [['desktop', 1280, 720], ['mobile', 375, 667]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400); // dialog animation
    await page.screenshot({ path: `screenshots/am038-emails-${name}-${size}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
};

test.skip(!DATABASE_URL, 'DATABASE_URL is required to insert a cancel link');

test('a coach messages the roster, the cancel link frees one spot, and a coach cancels a session with a line for the families', async ({ page, browser }) => {
  const sql = postgres(DATABASE_URL!, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL!) ? false : 'require' });
  await loginAsDefaultUser(page);
  const me = await (await page.request.get(`${BASE_URL}/api/auth/me`)).json();
  await page.addInitScript((id) => localStorage.setItem(`onboarding_seen_${id}`, 'true'), me?.user?.id ?? me?.id);

  const tag = Date.now().toString(36);
  const org = await createOwnOrganization(`Speed Club ${tag}`);
  const post = async (url: string, data: object) => {
    const res = await page.request.post(`${BASE_URL}${url}`, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
  const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await (await page.request.get(settingsUrl)).json();
  const saveSettings = async (over: object) => {
    const { updatedAt } = await (await page.request.get(settingsUrl)).json();
    const saved = await page.request.put(settingsUrl, { data: { ...original, ...over, updatedAt } });
    expect(saved.ok(), await saved.text()).toBeTruthy();
  };

  const proofs: string[] = [];
  /** What redeeming the emailed link leaves behind */
  const verify = async (userId: string, email: string) => {
    const token = crypto.randomUUID();
    proofs.push(token);
    await sql`INSERT INTO email_verification_tokens (user_id, email, token, is_used, expires_at) VALUES (${userId}, ${email}, ${token}, true, now())`;
  };

  let locationId: string | undefined;
  try {
    await saveSettings({ sessionsEnabled: true, timeZone: 'America/Chicago' });
    const location = await post(`/api/organizations/${org.id}/session-locations`, { publicArea: `E2E City ${tag}`, address: '1 Track Rd', mapUrl: null });
    locationId = location.id;
    const sessionDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const [session] = await post(`/api/organizations/${org.id}/sessions`, {
      name: `Speed ${tag}`, focus: null, levels: ['adult'], locationId, sessionDate, startTime: '17:00', endTime: '18:15', spots: 4,
      bookingMode: 'coach_assigned', hidden: true, publish: true,
    });
    const names = ['Ana', 'Ben'];
    for (const firstName of names) {
      const athlete = await post('/api/athletes', {
        firstName, lastName: `Mail${tag}`, birthDate: '1995-04-01', emails: [`${firstName.toLowerCase()}_${tag}@example.com`], status: 'active', organizationId: org.id,
      });
      await post(`/api/sessions/${session.id}/bookings`, { athleteId: athlete.id });
    }
    const card = (first: string) => page.getByRole('button', { name: `Open card of ${first} Mail${tag}` });
    const [booking] = await sql`SELECT b.id FROM session_bookings b JOIN users u ON u.id = b.athlete_id WHERE b.session_id = ${session.id} AND u.first_name = 'Ana'`;
    const token = crypto.randomBytes(32).toString('hex');
    await sql`INSERT INTO session_cancel_tokens (token_hash, booking_id, email_id)
      SELECT ${crypto.createHash('sha256').update(token).digest('hex')}, ${booking.id}, id FROM session_email_outbox WHERE kind = 'booked' AND payload->'bookingIds' ? ${booking.id}`;

    // The coach messages the roster; only Ben has a verified address
    const [coach] = await sql`SELECT id, emails[1] AS email FROM users WHERE id = ${me?.user?.id ?? me?.id}`;
    const [ben] = await sql`SELECT u.id, u.emails[1] AS email FROM session_bookings b JOIN users u ON u.id = b.athlete_id WHERE b.session_id = ${session.id} AND u.first_name = 'Ben'`;
    await verify(coach.id, coach.email);
    await page.goto(`${BASE_URL}/sessions/${session.id}`);
    await expect(page.getByRole('button', { name: 'Message roster' })).toBeVisible();
    await shoot(page, 'roster');
    await page.getByRole('button', { name: 'Message roster' }).click();
    const messageDialog = page.getByRole('dialog');
    await messageDialog.getByLabel('Message').fill('Bring spikes.\nPark behind the gym.');
    await messageDialog.getByRole('button', { name: 'Send message' }).click();
    await expect(messageDialog.getByRole('alert')).toContainText('Nobody can be reached');
    await verify(ben.id, ben.email);
    await messageDialog.getByLabel('Message').fill('Bring spikes.\nPark behind the gym');
    await expect(messageDialog.getByRole('alert')).toHaveCount(0);
    await shoot(page, 'message-roster');
    await messageDialog.getByRole('button', { name: 'Send message' }).click();
    await expect(messageDialog.getByRole('status')).toContainText(`Ana Mail${tag}`);
    await shoot(page, 'message-roster-unreachable');
    await messageDialog.getByRole('button', { name: 'Done' }).click();
    const messages = await sql`SELECT athlete_id, payload->>'note' AS note FROM session_email_outbox WHERE session_id = ${session.id} AND kind = 'message'`;
    expect(messages.map((m) => [m.athlete_id, m.note])).toEqual([[ben.id, 'Bring spikes.\nPark behind the gym']]);

    // The family, signed out. A link works only while its address is verified.
    const [ana] = await sql`SELECT u.id, u.emails[1] AS email FROM users u JOIN session_bookings b ON u.id = b.athlete_id WHERE b.id = ${booking.id}`;
    await verify(ana.id, ana.email);
    const signedOut = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const family = await signedOut.newPage();
    await family.goto(`${BASE_URL}/cancel-booking?token=${token}`);
    await expect(family.getByRole('heading', { name: "Cancel Ana's spot?" })).toBeVisible();
    await expect(family.getByText('5:00 PM to 6:15 PM (Central Time)')).toBeVisible();
    await shoot(family, 'cancel-link');
    await page.goto(`${BASE_URL}/sessions/${session.id}`);
    await expect(card('Ana')).toBeVisible(); // opening the link changed nothing
    await family.getByRole('button', { name: 'Cancel this spot' }).click();
    await expect(family.getByRole('heading', { name: 'Spot cancelled' })).toBeVisible();
    await shoot(family, 'cancel-link-done');
    await family.reload();
    await expect(family.getByRole('heading', { name: 'This link does not work' })).toBeVisible();
    await shoot(family, 'cancel-link-dead');
    await signedOut.close();
    await page.reload();
    await expect(card('Ben')).toBeVisible();
    await expect(card('Ana')).toHaveCount(0);

    // The coach reads who is told
    await page.getByRole('button', { name: `Remove Ben Mail${tag}` }).click();
    await expect(page.getByRole('dialog')).toContainText('The family is told by email, if their address is verified.');
    await shoot(page, 'remove-athlete');
    await page.getByRole('button', { name: 'Keep athlete' }).click();

    // The organization moved to another time zone since
    await saveSettings({ sessionsEnabled: true, timeZone: 'America/Denver' });
    await page.goto(`${BASE_URL}/sessions/${session.id}/edit`);
    const zoneWarning = page.getByText('These times are in Central Time, but your organization now uses Mountain Time.');
    await zoneWarning.scrollIntoViewIfNeeded();
    await expect(zoneWarning).toBeVisible();
    await shoot(page, 'edit-time-zone');

    await page.goto(`${BASE_URL}/sessions/${session.id}`);
    await page.getByRole('button', { name: `Actions for ${session.name}` }).click();
    await page.getByRole('menuitem', { name: 'Cancel session' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('1 athlete is booked. Families with a verified email address are told by email.');
    await dialog.getByLabel('Line for the email (optional)').fill('The track is closed.');
    await shoot(page, 'cancel-session');
    await dialog.getByRole('button', { name: 'Cancel session' }).click();
    await expect(page.getByText('Session cancelled', { exact: true })).toBeVisible();
    const [mail] = await sql`SELECT payload->>'note' AS note FROM session_email_outbox WHERE session_id = ${session.id} AND kind = 'cancelled'`;
    expect(mail.note).toBe('The track is closed.');
  } finally {
    if (proofs.length > 0) await sql`DELETE FROM email_verification_tokens WHERE token IN ${sql(proofs)}`;
    await deactivateOrganization(org.id);
    await sql.end();
  }
});
