import { test, expect, type Browser, type Page } from '@playwright/test';
import bcrypt from 'bcrypt';
import postgres from 'postgres';
import { loginAsDefaultUser } from './helpers/auth';
import { createOwnOrganization, deactivateOrganization } from './helpers/organization';

/**
 * FAMILY SESSIONS E2E Tests (AM-FEAT-038 PR 11)
 *
 * A parent books an open session for one of two children, gets the address, adds an emergency contact and cancels. An
 * adult athlete books for themself, sees their coach-assigned hidden session, and gives that spot up.
 *
 * Needs DATABASE_URL of the database the app under test uses (to give the accounts a password and link the children),
 * and an app WITHOUT email credentials. The default E2E user must be a site admin. Run locally until the E2E suite is
 * green (#490). SCREENSHOTS=1 also writes the pictures in screenshots/.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const DATABASE_URL = process.env.DATABASE_URL;
const PASSWORD = 'FamilyPassword1!';

const shoot = async (page: Page, name: string) => {
  if (!process.env.SCREENSHOTS) return;
  for (const [size, width, height] of [['desktop', 1280, 720], ['mobile', 375, 667]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400); // dialog animation
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} ${size} scrolls sideways`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `screenshots/am038-family-${name}-${size}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
};

test.skip(!DATABASE_URL, 'DATABASE_URL is required to prepare the family accounts');

test('a parent and an adult athlete book, see and cancel their sessions', async ({ page, browser }) => {
  const sql = postgres(DATABASE_URL!, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL!) ? false : 'require' });
  await loginAsDefaultUser(page);

  const tag = Date.now().toString(36);
  const org = await createOwnOrganization(`Speed Club ${tag}`);
  const hash = await bcrypt.hash(PASSWORD, 10);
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
  const signIn = async (b: Browser, username: string, userId: string) => {
    const context = await b.newContext({ storageState: { cookies: [], origins: [] }, timezoneId: 'America/Chicago' });
    const res = await context.request.post(`${BASE_URL}/api/auth/login`, { data: { username, password: PASSWORD } });
    expect(res.ok(), await res.text()).toBeTruthy();
    const member = await context.newPage();
    await member.addInitScript((id) => localStorage.setItem(`onboarding_seen_${id}`, 'true'), userId);
    return member;
  };

  let locationId: string | undefined;
  try {
    await saveSettings({ sessionsEnabled: true, timeZone: 'America/Chicago', contactNumber: '512-555-0100', waiverUrl: 'https://example.com/waiver' });
    const location = await post(`/api/organizations/${org.id}/session-locations`, { publicArea: `E2E City ${tag}`, address: '1 Track Rd, Austin, TX', mapUrl: null });
    locationId = location.id;
    const sessionDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const mkSession = async (name: string, over: object = {}) => (await post(`/api/organizations/${org.id}/sessions`, {
      name: `${name} ${tag}`, focus: 'First three steps', levels: ['middle_school', 'high_school'], locationId, sessionDate, startTime: '17:00', endTime: '18:15', spots: 1,
      bookingMode: 'open', hidden: false, publish: true, ...over,
    }))[0];
    const youth = await mkSession('Acceleration');
    const adult = await mkSession('Top speed', { levels: ['adult'], startTime: '18:30', endTime: '19:30' });
    const placed = await mkSession('Block', { levels: ['adult'], bookingMode: 'coach_assigned', hidden: true, startTime: '19:30', endTime: '20:30' });

    const mkAthlete = (firstName: string, birthDate: string) => post('/api/athletes', {
      firstName, lastName: `Fam${tag}`, birthDate, emails: [`${firstName.toLowerCase()}_${tag}@example.com`], status: 'active', organizationId: org.id,
    });
    const year = new Date().getFullYear();
    const [ana, ben, sam] = [await mkAthlete('Ana', `${year - 15}-01-02`), await mkAthlete('Ben', `${year - 14}-01-02`), await mkAthlete('Sam', '1995-04-01')];
    // B4: a minor needs a parent email on file, which creating an athlete does not store
    await sql`UPDATE users SET parent_email = ${`parent_${tag}@example.com`} WHERE id IN (${ana.id}, ${ben.id})`;
    await sql`UPDATE users SET username = ${`sam_${tag}`}, password = ${hash}, is_active = true, is_email_verified = true WHERE id = ${sam.id}`;
    const [parent] = await sql`INSERT INTO users (username, first_name, last_name, full_name, emails, password, is_email_verified, birth_date)
      VALUES (${`pat_${tag}`}, 'Pat', ${`Fam${tag}`}, ${`Pat Fam${tag}`}, ${[`parent_${tag}@example.com`]}, ${hash}, true, '1985-01-01') RETURNING id`;
    for (const child of [ana, ben]) await sql`INSERT INTO parent_athlete_links (parent_user_id, athlete_user_id, parent_email, is_active) VALUES (${parent.id}, ${child.id}, ${`parent_${tag}@example.com`}, true)`;
    await post(`/api/sessions/${placed.id}/bookings`, { athleteId: sam.id });

    // The parent
    const pat = await signIn(browser, `pat_${tag}`, parent.id);
    await pat.goto(`${BASE_URL}/parent-dashboard`);
    await pat.getByRole('link', { name: 'Sessions', exact: true }).first().click();
    await expect(pat.getByRole('region', { name: `Ana Fam${tag}` })).toContainText('No sessions ahead.');
    await pat.getByRole('link', { name: 'Book a session' }).click();
    const row = pat.getByRole('listitem').filter({ hasText: `Acceleration ${tag}` });
    await expect(row).toContainText('Open');
    await expect(row).toContainText('Middle school, High school');
    await expect(row).not.toContainText('Track Rd');
    await expect(pat.getByRole('listitem').filter({ hasText: `Top speed ${tag}` })).toContainText('This session is for a different level.');
    await expect(pat.getByText(`Block ${tag}`)).toHaveCount(0);
    await shoot(pat, 'schedule');
    await row.getByRole('link', { name: `Acceleration ${tag}` }).click();
    await expect(pat.getByRole('button', { name: `Book Ben Fam${tag}` })).toBeVisible();
    await shoot(pat, 'session');
    await pat.getByRole('button', { name: `Book Ana Fam${tag}` }).click();
    await expect(pat.getByText('1 Track Rd, Austin, TX')).toBeVisible();
    await expect(pat.getByRole('link', { name: 'Sign the waiver' })).toBeVisible();
    await expect(pat.getByRole('button', { name: `Book Ben Fam${tag}` })).toHaveCount(0); // that was the last spot
    await expect(pat.getByRole('heading', { name: `Add an emergency contact for Ana Fam${tag}` })).toBeVisible();
    await shoot(pat, 'session-booked');
    const download = pat.waitForEvent('download');
    await pat.getByRole('button', { name: 'Add to calendar' }).click();
    await expect(pat.getByRole('menuitem', { name: 'Add to Google Calendar' })).toHaveAttribute('href', /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE&/);
    await shoot(pat, 'calendar-session');
    await pat.getByRole('menuitem', { name: /\.ics file/ }).click();
    expect((await download).suggestedFilename()).toMatch(/\.ics$/);
    await pat.getByRole('button', { name: 'Edit emergency contact' }).click();
    await pat.getByLabel('Emergency contact name').fill('Gran');
    await pat.getByLabel('Emergency contact phone').fill('512-555-0177');
    await pat.getByRole('button', { name: 'Save' }).click();
    await expect(pat.getByRole('heading', { name: /Add an emergency contact/ })).toHaveCount(0);

    await pat.goto(`${BASE_URL}/my-sessions`);
    const mine = pat.getByRole('region', { name: `Ana Fam${tag}` });
    await expect(mine).toContainText('1 Track Rd, Austin, TX');
    await shoot(pat, 'my-sessions');
    await mine.getByRole('button', { name: /^Add to calendar: / }).click();
    await expect(pat.getByRole('menuitem', { name: 'Add to Google Calendar' })).toBeVisible();
    await shoot(pat, 'calendar-my-sessions');
    await pat.keyboard.press('Escape');
    await mine.getByRole('button', { name: /Cancel the spot of Ana/ }).click();
    await expect(pat.getByRole('dialog')).toContainText('You can book again while there is room.');
    await shoot(pat, 'cancel');
    await pat.getByRole('button', { name: 'Cancel spot', exact: true }).last().click();
    await expect(mine).toContainText('No sessions ahead.');
    expect(await sql`SELECT end_reason, ended_by FROM session_bookings WHERE session_id = ${youth.id}`).toMatchObject([{ end_reason: 'cancelled_by_family', ended_by: parent.id }]);
    await pat.context().close();

    // The adult athlete
    const self = await signIn(browser, `sam_${tag}`, sam.id);
    await self.goto(`${BASE_URL}/my-sessions/${adult.id}`);
    await self.getByRole('button', { name: 'Book', exact: true }).click();
    await expect(self.getByText('1 Track Rd, Austin, TX')).toBeVisible();
    await self.goto(`${BASE_URL}/my-dashboard`);
    await self.getByRole('link', { name: 'My Sessions', exact: true }).first().click();
    await expect(self.getByRole('listitem').filter({ hasText: `Top speed ${tag}` })).toBeVisible();
    await self.getByRole('link', { name: `Block ${tag}` }).click();
    await shoot(self, 'coach-placed');
    await self.getByRole('button', { name: 'Cancel your spot' }).click();
    await expect(self.getByRole('dialog')).toContainText('Only your coach can give the spot back.');
    await self.getByRole('dialog').getByRole('button', { name: 'Cancel spot' }).click();
    await expect(self).toHaveURL(/\/my-sessions$/);
    await expect(self.getByText(`Block ${tag}`)).toHaveCount(0);
    await self.goto(`${BASE_URL}/my-sessions/${placed.id}`);
    await expect(self.getByText('This session was not found.')).toBeVisible();
    await self.context().close();
  } finally {
    await deactivateOrganization(org.id);
    await sql.end();
  }
});
