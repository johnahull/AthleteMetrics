import { test, expect, Page } from '@playwright/test';
import { loginAsDefaultUser, loginWithCredentials, setCsrfHeader } from './helpers/auth';

/**
 * PAUSE, WAIVER AND SAFETY INFO E2E Tests (AM-FEAT-038)
 *
 * On the athlete profile a coach pauses and resumes an athlete, marks a waiver on file and voids it, and enters the
 * emergency contact and medical notes. The default E2E user must be a site admin: it creates the coach and the athlete.
 * The coach signs in, because a site admin without a role in the organization does not see the safety info. The
 * athlete's and parent's side is covered by tests/integration/session-athletes.test.ts. Run locally until the E2E
 * suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const PASSWORD = 'E2eCoachPass1!';

async function setup(page: Page) {
  await loginAsDefaultUser(page);
  const list = await page.request.get(`${BASE_URL}/api/organizations`);
  test.skip(!list.ok(), 'The default E2E user is not a site admin');
  const org = (await list.json()).find((o: any) => o.isActive !== false);
  test.skip(!org, 'No organization available');

  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const username = `e2e_coach_${tag}`;
  const coach = await page.request.post(`${BASE_URL}/api/organizations/${org.id}/users`, {
    data: { username, password: PASSWORD, firstName: 'Casey', lastName: 'Coach', emails: [`${username}@example.com`], role: 'coach' },
  });
  expect(coach.ok(), await coach.text()).toBeTruthy();
  const athlete = await page.request.post(`${BASE_URL}/api/athletes`, {
    data: { firstName: 'Sasha', lastName: `Session${tag}`, birthDate: '2010-04-01', status: 'active', organizationId: org.id },
  });
  expect(athlete.ok(), await athlete.text()).toBeTruthy();

  const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
  const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await (await page.request.get(settingsUrl)).json();
  const enabled = await page.request.put(settingsUrl, { data: { ...original, sessionsEnabled: true, timeZone: original.timeZone ?? 'America/Chicago' } });
  expect(enabled.ok(), await enabled.text()).toBeTruthy();
  const restore = async () => {
    await page.context().clearCookies(); // still signed in as the coach
    await loginAsDefaultUser(page);
    await page.request.put(settingsUrl, { data: { ...original, updatedAt: (await (await page.request.get(settingsUrl)).json()).updatedAt } });
  };
  return { username, athleteId: (await athlete.json()).id as string, restore };
}

test('a coach pauses an athlete, marks and voids a waiver, and enters safety info', async ({ page }) => {
  const { username, athleteId, restore } = await setup(page);
  try {
    await loginWithCredentials(page, username, PASSWORD);
    await setCsrfHeader(page);
    // A new account gets the welcome tour, which covers the page
    await page.request.put(`${BASE_URL}/api/profile/onboarding-status`, { data: { completed: true } });
    await page.goto(`${BASE_URL}/athletes/${athleteId}`);
    const card = page.getByTestId('athlete-session-card');

    await expect(card.getByText('Cleared', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Pause' }).click();
    await expect(card.getByText('Paused', { exact: true })).toBeVisible();
    await page.reload();
    await expect(card.getByText('Paused', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Resume' }).click();
    await expect(card.getByText('Cleared', { exact: true })).toBeVisible();

    await expect(card.getByText('Missing', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Mark waiver on file' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel("Signer's name").fill('Pat Parent');
    await dialog.getByLabel('Date signed').fill('2026-01-10');
    await dialog.getByLabel('Where the copy is kept').fill('Office binder');
    await dialog.getByRole('button', { name: 'Save waiver' }).click();
    await expect(dialog.getByText('Confirm that a parent or guardian signed')).toBeVisible();
    await dialog.getByRole('checkbox', { name: /parent or guardian/ }).click();
    await dialog.getByRole('button', { name: 'Save waiver' }).click();
    await expect(card.getByText('On file', { exact: true })).toBeVisible();
    await expect(card.getByText(/signed by Pat Parent on Jan 10, 2026/)).toBeVisible();

    await card.getByRole('button', { name: 'Void waiver signed by Pat Parent' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Void waiver' }).click();
    await expect(card.getByText('Missing', { exact: true })).toBeVisible();
    await expect(card.getByText(/Voided by Casey Coach/)).toBeVisible();

    await expect(card.getByText('No emergency contact')).toBeVisible();
    await card.getByRole('button', { name: 'Edit emergency contact and medical notes' }).click();
    await dialog.getByLabel('Emergency contact name').fill('Gran Example');
    await dialog.getByLabel('Emergency contact phone').fill('512-555-0100');
    await dialog.getByLabel('Medical notes').fill('Peanut allergy');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(card.getByRole('link', { name: '512-555-0100' })).toHaveAttribute('href', 'tel:5125550100');
    await expect(card.getByText('Peanut allergy')).toBeVisible();
  } finally {
    await restore();
  }
});
