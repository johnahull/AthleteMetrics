import { test, expect, type Page } from '@playwright/test';
import bcrypt from 'bcrypt';
import postgres from 'postgres';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * PUBLIC SCHEDULE E2E Tests (AM-FEAT-038 PR 12)
 *
 * The admin copies the link; a visitor sees Open, Full and Coach placement without names, counts or the address; an
 * athlete signs in from a session, lands back on it and books with one tap.
 *
 * Needs DATABASE_URL of the database the app under test uses (to give the athlete a password), and an app WITHOUT email
 * credentials. The default E2E user must be a site admin. Run locally until the E2E suite is green (#490).
 * SCREENSHOTS=1 also writes the pictures in screenshots/.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const DATABASE_URL = process.env.DATABASE_URL;
const PASSWORD = 'PublicPassword1!';

const shoot = async (page: Page, name: string) => {
  if (!process.env.SCREENSHOTS) return;
  for (const [size, width, height] of [['desktop', 1280, 720], ['mobile', 375, 667]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} ${size} scrolls sideways`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `screenshots/am038-public-${name}-${size}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
};

test.skip(!DATABASE_URL, 'DATABASE_URL is required to prepare the athlete account');

test('a visitor reads the schedule, signs in from a session and books it', async ({ page, browser }) => {
  const sql = postgres(DATABASE_URL!, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL!) ? false : 'require' });
  await loginAsDefaultUser(page);
  const tag = Date.now().toString(36);
  const slug = `e2e-${tag}`;
  const post = async (url: string, data: object) => {
    const res = await page.request.post(`${BASE_URL}${url}`, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const created = await page.request.post(`${BASE_URL}/api/organizations`, { data: { name: `Speed Club ${tag}` } });
  test.skip(created.status() === 403, 'The default E2E user is not a site admin');
  expect(created.ok(), await created.text()).toBeTruthy();
  const org = await created.json(); // its own, so nothing else is on the page
  const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
  const saveSettings = async (over: object) => {
    const { waiverCurrentVersion, waiverOldestAcceptedVersion, updatedAt, ...original } = await (await page.request.get(settingsUrl)).json();
    const saved = await page.request.put(settingsUrl, { data: { ...original, ...over, updatedAt } });
    expect(saved.ok(), await saved.text()).toBeTruthy();
  };
  const on = {
    sessionsEnabled: true, publicPageEnabled: true, publicSlug: slug, timeZone: 'America/Chicago', contactNumber: '512-555-0100', websiteUrl: 'https://example.com',
    introSentence: 'Speed and agility training for field athletes.', evaluationUrl: 'https://example.com/evaluation',
  };

  try {
    await saveSettings(on);
    const locationId = (await post(`/api/organizations/${org.id}/session-locations`, { publicArea: `E2E City ${tag}`, address: '1 Track Rd, Austin, TX', mapUrl: null })).id;
    const sessionDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const mkSession = async (name: string, over: object = {}) => (await post(`/api/organizations/${org.id}/sessions`, {
      name: `${name} ${tag}`, focus: 'First three steps', ageGroup: 'adult', locationId, sessionDate, startTime: '17:00', endTime: '18:15', spots: 1,
      bookingMode: 'open', hidden: false, weeks: 1, publish: true, ...over,
    }))[0];
    const open = await mkSession('Acceleration');
    const full = await mkSession('Top speed', { startTime: '18:30', endTime: '19:30' });
    await mkSession('Block', { bookingMode: 'coach_assigned', startTime: '19:30', endTime: '20:30' });
    await mkSession('Secret', { bookingMode: 'coach_assigned', hidden: true });

    const mkAthlete = (firstName: string) => post('/api/athletes', {
      firstName, lastName: `Pub${tag}`, birthDate: '1995-04-01', emails: [`${firstName.toLowerCase()}_${tag}@example.com`], status: 'active', organizationId: org.id,
    });
    const [sam, max] = [await mkAthlete('Sam'), await mkAthlete('Max')];
    await sql`UPDATE users SET username = ${`sam_${tag}`}, password = ${await bcrypt.hash(PASSWORD, 10)}, is_active = true, is_email_verified = true WHERE id = ${sam.id}`;
    await post(`/api/sessions/${full.id}/bookings`, { athleteId: max.id });

    // A visitor
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, timezoneId: 'America/Chicago' });
    const visitor = await context.newPage();
    await visitor.addInitScript((id) => localStorage.setItem(`onboarding_seen_${id}`, 'true'), sam.id);
    const answer = visitor.waitForResponse((r) => r.url().includes('/api/public/schedules/'));
    expect((await visitor.goto(`${BASE_URL}/schedule/${slug}`))!.headers()['x-robots-tag']).toBe('noindex, nofollow');
    expect(await (await answer).text()).not.toMatch(/Track Rd|Max|Secret|adult|spots/);
    const row = (name: string) => visitor.getByRole('listitem').filter({ hasText: `${name} ${tag}` });
    await expect(visitor.getByRole('heading', { level: 1, name: org.name })).toBeVisible();
    await expect(visitor.getByRole('link', { name: 'Get started' })).toHaveAttribute('href', 'https://example.com/evaluation');
    await expect(row('Acceleration')).toContainText('Open');
    await expect(row('Top speed')).toContainText('This session is full. Text us about other times.');
    await expect(row('Block')).toContainText('Coach placement');
    await expect(row('Secret')).toHaveCount(0);
    await shoot(visitor, 'schedule');

    // F2: back on the chosen session after signing in, then one tap
    await row('Acceleration').getByRole('link', { name: /Sign in to book/ }).click();
    await visitor.getByTestId('input-username').fill(`sam_${tag}`);
    await visitor.getByTestId('input-password').fill(PASSWORD);
    await visitor.getByTestId('button-login').click();
    await expect(visitor).toHaveURL(`${BASE_URL}/my-sessions/${open.id}`);
    await visitor.getByRole('button', { name: 'Book', exact: true }).click();
    await expect(visitor.getByText('1 Track Rd, Austin, TX')).toBeVisible();

    await visitor.goto(`${BASE_URL}/schedule/${slug}`);
    await expect(row('Acceleration')).toContainText('Full'); // that was the last spot
    await expect(row('Acceleration').getByRole('link', { name: `Acceleration ${tag}` })).toHaveAttribute('href', `/my-sessions/${open.id}`);

    // Nothing planned, then no page
    await sql`UPDATE training_sessions SET hidden = true, booking_mode = 'coach_assigned' WHERE organization_id = ${org.id}`;
    await visitor.reload();
    await expect(visitor.getByText('New sessions are posted here. Start with an evaluation.')).toBeVisible();
    await shoot(visitor, 'empty');
    await saveSettings({ publicPageEnabled: false });
    await visitor.reload();
    await expect(visitor.getByText(/There is no schedule at this link/)).toBeVisible();
    await shoot(visitor, 'no-page');
    await context.close();

    // The admin's link
    await saveSettings({ publicPageEnabled: true });
    await page.goto(`${BASE_URL}/organizations/${org.id}/settings/admin`);
    const card = page.getByTestId('session-settings-card');
    await expect(card.getByRole('link', { name: `${BASE_URL}/schedule/${slug}` })).toBeVisible();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await card.getByRole('button', { name: 'Copy link' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${BASE_URL}/schedule/${slug}`);
    await shoot(page, 'settings-link');
  } finally {
    await sql`UPDATE organizations SET is_active = false WHERE id = ${org.id}`;
    await sql.end();
  }
});
