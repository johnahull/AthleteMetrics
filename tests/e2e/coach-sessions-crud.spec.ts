import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser, loginWithCredentials, setCsrfHeader } from './helpers/auth';
import { createOwnOrganization, deactivateOrganization } from './helpers/organization';

/**
 * COACH SESSIONS E2E Tests (AM-FEAT-038)
 *
 * An org admin adds a location, saves a draft, publishes and deletes it, then makes a repeat on two weekdays without
 * one date, moves this and later dates, cancels several and adds some. The sessions are next year in July, away from real ones. The default E2E user must be a
 * site admin, and DATABASE_URL the database the app under test uses. Run locally until the E2E suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const PASSWORD = 'E2eAdminPass1!';
const unique = Date.now().toString(36);
const NAME = `E2E Speed ${unique}`;
const AREA = `E2E City ${unique}`;

/** The first Tuesday on or after 1 July next year, plus some days */
const day = (days = 0) => {
  const d = new Date(Date.UTC(new Date().getFullYear() + 1, 6, 1));
  d.setUTCDate(1 + ((9 - d.getUTCDay()) % 7) + days);
  return d.toISOString().slice(0, 10);
};
const sessionsIn = (page: Page) => page.getByRole('listitem').filter({ hasText: NAME });
const act = async (page: Page, action: string) => {
  await sessionsIn(page).first().getByRole('button', { name: `Actions for ${NAME}` }).click();
  await page.getByRole('menuitem', { name: action }).click();
};

test('a coach plans, publishes, moves, cancels and deletes sessions', async ({ page }) => {
  await loginAsDefaultUser(page);
  const org = await createOwnOrganization(`Speed Club ${unique}`);
  const username = `e2e_admin_${unique}`;
  const admin = await page.request.post(`${BASE_URL}/api/organizations/${org.id}/users`, {
    data: { username, password: PASSWORD, firstName: 'Ada', lastName: 'Admin', emails: [`${username}@example.com`], role: 'org_admin' },
  });
  expect(admin.ok(), await admin.text()).toBeTruthy();
  const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;

  try {
    const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await (await page.request.get(settingsUrl)).json();
    const enabled = await page.request.put(settingsUrl, { data: { ...original, sessionsEnabled: true, timeZone: 'America/Chicago' } });
    expect(enabled.ok(), await enabled.text()).toBeTruthy();
    await loginWithCredentials(page, username, PASSWORD); // a site admin has no Sessions link
    await setCsrfHeader(page);
    // A new account gets the welcome tour, which covers the page
    await page.request.put(`${BASE_URL}/api/profile/onboarding-status`, { data: { completed: true } });
    await page.goto(`${BASE_URL}/`);
    await page.getByRole('link', { name: 'Sessions', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible();

    // Draft, with a new location
    await page.getByRole('link', { name: 'New session' }).click();
    await page.getByLabel('Name').fill(NAME);
    await page.getByRole('checkbox', { name: /^High school/ }).click();
    await page.getByRole('button', { name: 'Manage locations' }).click();
    await page.getByLabel('Public area').fill(AREA);
    await page.getByLabel('Map link').fill('https://maps.app.goo.gl/AbC123'); // instead of an address
    await page.getByRole('button', { name: 'Add location' }).click();
    await expect(page.getByRole('combobox', { name: 'Location' })).toContainText(AREA);
    await page.getByLabel('Date').fill(day());
    await page.getByLabel('Start time').fill('17:00');
    await page.getByLabel('End time').fill('18:00');
    await page.getByLabel('Spots').fill('6');
    await page.getByRole('button', { name: 'Save as draft' }).click();
    await expect(sessionsIn(page)).toContainText('Draft');
    await expect(sessionsIn(page)).toContainText('5:00 PM – 6:00 PM');

    // The coach's own calendar
    await sessionsIn(page).getByRole('button', { name: `Actions for ${NAME}` }).click();
    await expect(page.getByRole('menuitem', { name: 'Add to Google Calendar' })).toHaveAttribute('href', /calendar\.google\.com/);
    if (process.env.SCREENSHOTS) {
      for (const [size, width, height] of [['desktop', 1280, 720], ['mobile', 375, 667]] as const) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(400);
        await page.screenshot({ path: `screenshots/am038-family-calendar-coach-${size}.png`, fullPage: true });
      }
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    await page.keyboard.press('Escape');

    // Publish it
    await act(page, 'Edit');
    await page.getByRole('checkbox', { name: /^Adult/ }).click();
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(sessionsIn(page)).toContainText('0 of 6 booked');
    await expect(sessionsIn(page)).toContainText('High school, Adult');
    await expect(sessionsIn(page)).not.toContainText('Draft');
    await act(page, 'Delete session');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete session' }).click();
    await expect(sessionsIn(page)).toHaveCount(0);

    // A repeat on Tuesday and Saturday, without the second Tuesday
    await page.getByRole('link', { name: 'New session' }).click();
    await page.getByLabel('Name').fill(NAME);
    await page.getByRole('checkbox', { name: /^Adult/ }).click();
    await page.getByRole('combobox', { name: 'Location' }).click();
    await page.getByRole('option', { name: AREA }).click();
    await page.getByLabel('Date').fill(day());
    await page.getByLabel('Start time').fill('06:00');
    await page.getByLabel('End time').fill('07:00');
    await page.getByLabel('Spots').fill('4');
    await page.getByRole('switch', { name: 'Repeat' }).click();
    await page.getByRole('button', { name: 'Add weekly time' }).click();
    const saturday = page.getByRole('group', { name: 'Weekly time 2' });
    await saturday.getByRole('combobox', { name: 'Day' }).click();
    await page.getByRole('option', { name: 'Saturday' }).click();
    await saturday.getByLabel('Start time').fill('09:00');
    await saturday.getByLabel('End time').fill('10:00');
    await page.getByLabel('Number of sessions', { exact: true }).fill('6');
    await page.getByRole('checkbox', { name: /^Tue/ }).nth(1).click();
    await page.getByRole('button', { name: 'Publish 5 sessions' }).click();
    await expect(sessionsIn(page)).toHaveCount(2);
    await expect(sessionsIn(page).first()).toContainText('Repeats');

    // This and later Tuesdays move to Wednesday; Saturday stays
    await act(page, 'Edit');
    await page.getByLabel('Date').fill(day(1));
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByRole('radio', { name: 'This and later dates' }).click();
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.getByRole('heading', { name: 'Dates that change (2)' })).toBeVisible();
    await page.getByRole('button', { name: 'Change 2 sessions' }).click();
    await expect(page.getByRole('heading', { level: 2, name: /^Wednesday/ })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: /^Saturday/ })).toBeVisible();

    // The second week had only its Saturday; the third has both
    await page.goto(`${BASE_URL}/sessions?week=${day(14)}`);
    await expect(page.getByRole('heading', { level: 2, name: /^Wednesday/ })).toBeVisible();

    // Cancelled dates stay in the list
    await act(page, 'Cancel several dates');
    await page.getByRole('button', { name: 'This and later dates' }).click();
    await page.getByRole('button', { name: 'Cancel 2 sessions' }).click();
    await expect(sessionsIn(page).filter({ hasText: 'Cancelled' })).toHaveCount(2);

    // Four more weeks
    await act(page, 'Add more dates');
    await page.getByRole('button', { name: 'Publish 8 sessions' }).click();
    await page.goto(`${BASE_URL}/sessions?week=${day(21)}`);
    await expect(sessionsIn(page)).toHaveCount(2);

    // The month: choose a day, open its session and come back to the month
    const long = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
    const wednesday = day(22);
    await page.goto(`${BASE_URL}/sessions?view=month&month=${wednesday.slice(0, 7)}`);
    const dayButton = page.getByRole('button', { name: new RegExp(`^${long(wednesday)}, 1 session$`) });
    await dayButton.click();
    await page.locator('section').getByRole('link', { name: NAME, exact: true }).click(); // the day's list, not the grid
    await page.locator(`a[href="/sessions?week=${wednesday}"]`).click();
    await expect(dayButton).toHaveAttribute('aria-pressed', 'true');

    // On a phone the whole day is the button
    await page.setViewportSize({ width: 375, height: 667 });
    const box = (await dayButton.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  } finally {
    await deactivateOrganization(org.id);
  }
});
