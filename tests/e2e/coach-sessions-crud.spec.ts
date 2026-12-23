import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * COACH SESSIONS E2E Tests (AM-FEAT-038)
 *
 * An org admin adds a location, saves a draft, publishes it, makes weekly copies, moves one date, cancels one and
 * deletes the rest. The sessions are next year in July, away from real ones. The default E2E user must be an org admin.
 * Run locally until the E2E suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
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
  await sessionsIn(page).getByRole('button', { name: `Actions for ${NAME}` }).click();
  await page.getByRole('menuitem', { name: action }).click();
};

test('a coach plans, publishes, moves, cancels and deletes sessions', async ({ page }) => {
  await loginAsDefaultUser(page);
  const me = await (await page.request.get(`${BASE_URL}/api/auth/me`)).json();
  await page.addInitScript((id) => localStorage.setItem(`onboarding_seen_${id}`, 'true'), me?.user?.id ?? me?.id);
  const organizations = await (await page.request.get(`${BASE_URL}/api/auth/me/organizations`)).json().catch(() => []);
  const orgId = organizations[0]?.organizationId;
  test.skip(!orgId, 'The default E2E user has no organization');
  const settingsUrl = `${BASE_URL}/api/organizations/${orgId}/session-settings`;
  const response = await page.request.get(settingsUrl);
  test.skip(!response.ok(), 'The default E2E user is not an admin of this organization');
  const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await response.json();
  const saveSettings = async (over: object) => {
    const { updatedAt } = await (await page.request.get(settingsUrl)).json();
    expect((await page.request.put(settingsUrl, { data: { ...original, ...over, updatedAt } })).ok()).toBe(true);
  };

  try {
    await saveSettings({ sessionsEnabled: true, timeZone: original.timeZone ?? 'America/Chicago' });
    await page.goto(`${BASE_URL}/`);
    await page.getByRole('link', { name: 'Sessions', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible();

    // Draft, with a new location
    await page.getByRole('link', { name: 'New session' }).click();
    await page.getByLabel('Name').fill(NAME);
    await page.getByRole('radio', { name: 'Youth' }).click();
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

    // Publish it
    await act(page, 'Edit');
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(sessionsIn(page)).toContainText('0 of 6 booked');
    await expect(sessionsIn(page)).not.toContainText('Draft');
    await act(page, 'Delete session');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete session' }).click();
    await expect(sessionsIn(page)).toHaveCount(0);

    // Weekly copies, then move one of them
    await page.getByRole('link', { name: 'New session' }).click();
    await page.getByLabel('Name').fill(NAME);
    await page.getByRole('radio', { name: 'Adult' }).click();
    await page.getByRole('combobox', { name: 'Location' }).click();
    await page.getByRole('option', { name: AREA }).click();
    await page.getByLabel('Date').fill(day());
    await page.getByLabel('Start time').fill('06:00');
    await page.getByLabel('End time').fill('07:00');
    await page.getByLabel('Spots').fill('4');
    await page.getByLabel('Number of weeks').fill('3');
    await page.getByRole('button', { name: 'Publish 3 sessions' }).click();
    await expect(sessionsIn(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Next week' }).click();
    await expect(page).toHaveURL(new RegExp(`week=${day(6)}`));
    await expect(sessionsIn(page)).toHaveCount(1);
    await act(page, 'Edit');
    await page.getByLabel('Date').fill(day(8));
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('heading', { level: 2, name: /^Wednesday/ })).toBeVisible();

    // Cancelled stays in the list
    await act(page, 'Cancel session');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel session' }).click();
    await expect(sessionsIn(page)).toContainText('Cancelled');
  } finally {
    for (const days of [0, 7, 14]) {
      const week = await (await page.request.get(`${BASE_URL}/api/organizations/${orgId}/sessions?week=${day(days)}`)).json().catch(() => null);
      for (const s of week?.sessions ?? []) if (s.name === NAME) await page.request.delete(`${BASE_URL}/api/sessions/${s.id}`);
    }
    const locations = await (await page.request.get(`${BASE_URL}/api/organizations/${orgId}/session-locations`)).json().catch(() => []);
    for (const l of Array.isArray(locations) ? locations : []) if (l.publicArea === AREA) await page.request.post(`${BASE_URL}/api/session-locations/${l.id}/retire`, { data: {} });
    await saveSettings({});
  }
});
