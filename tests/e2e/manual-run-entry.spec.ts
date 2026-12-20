/**
 * E2E: adding a sprint run by hand, from the athlete profile and from an event's results tab.
 *
 * Needs a user who can manage an organization, and the DASH_40YD metric. The CI E2E suite is red (#490),
 * so run this spec locally. Set RUN_SCREENSHOTS=1 to refresh screenshots/manual-run-*.png.
 */

import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser, setCsrfHeader } from './helpers/auth';

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const unique = Date.now().toString(36);
const today = new Date().toISOString().split('T')[0];

async function shot(page: Page, name: string) {
  if (!process.env.RUN_SCREENSHOTS) return;
  for (const [suffix, size] of [['desktop', { width: 1280, height: 720 }], ['mobile', { width: 375, height: 667 }]] as const) {
    await page.setViewportSize(size);
    // The results actions sit below the fold on a phone
    if (name === 'event-results') await page.getByRole('button', { name: 'Add Run' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `screenshots/manual-run-${name}-${suffix}.png`, animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
}

async function fillRun(page: Page, finalTime: string) {
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Final time (s)').fill(finalTime);
  await dialog.getByLabel('10 yd').fill('1.75');
  await dialog.getByLabel('20 yd').fill('2.95');
  await dialog.getByLabel('30 yd').fill('4.05');
  return dialog;
}

test.describe('Manual run entry', () => {
  test('saves a run from the athlete profile and from an event', async ({ page }) => {
    await loginAsDefaultUser(page);
    await setCsrfHeader(page);
    const api = page.request;

    const memberships = await (await api.get(`${BASE_URL}/api/auth/me/organizations`)).json();
    const organizationId = memberships[0]?.organizationId;
    expect(organizationId, 'the test user needs an organization').toBeTruthy();

    const athleteResponse = await api.post(`${BASE_URL}/api/athletes`, {
      data: {
        firstName: 'Runner', lastName: `Manual${unique}`, fullName: `Runner Manual${unique}`,
        emails: [`runner.${unique}@example.com`], birthDate: '2008-02-10', birthYear: 2008, sports: ['Soccer'],
      },
    });
    expect(athleteResponse.ok(), await athleteResponse.text()).toBeTruthy();
    const athlete = await athleteResponse.json();

    const teamResponse = await api.post(`${BASE_URL}/api/teams`, { data: { name: `Run Team ${unique}`, organizationId } });
    expect(teamResponse.ok(), await teamResponse.text()).toBeTruthy();
    const team = await teamResponse.json();
    const added = await api.post(`${BASE_URL}/api/teams/${team.id}/athletes`, { data: { athleteId: athlete.id } });
    expect(added.ok(), await added.text()).toBeTruthy();

    // Athlete profile
    await page.goto(`${BASE_URL}/athletes/${athlete.id}`);
    await page.getByRole('button', { name: 'Add Run' }).click();
    await fillRun(page, '5.1');
    await shot(page, 'dialog');
    await page.getByRole('button', { name: 'Save run' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    const rows = await (await api.get(`${BASE_URL}/api/measurements?athleteId=${athlete.id}`)).json();
    const list = Array.isArray(rows) ? rows : rows.measurements;
    expect(list.map((m: { metric: string }) => m.metric)).toEqual(expect.arrayContaining(['DASH_40YD', 'DASH_20YD']));

    // Event results tab
    const eventResponse = await api.post(`${BASE_URL}/api/events`, {
      data: {
        name: `Run Day ${unique}`, startDate: `${today}T00:00:00.000Z`, visibility: 'org_private',
        registrationMode: 'open', status: 'published', eventType: 'testing_day', organizationId,
      },
    });
    expect(eventResponse.ok(), await eventResponse.text()).toBeTruthy();
    const eventId = (await eventResponse.json()).id;
    const registered = await api.post(`${BASE_URL}/api/events/${eventId}/registrations/bulk-add`, {
      data: { userIds: [athlete.id], checkIn: true },
    });
    expect(registered.ok(), await registered.text()).toBeTruthy();

    await page.goto(`${BASE_URL}/events/${eventId}`);
    await page.getByRole('tab', { name: /results/i }).click();
    await shot(page, 'event-results');
    await page.getByRole('button', { name: 'Add Run' }).click();
    const dialog = await fillRun(page, '5.05');
    await dialog.getByTestId('run-athlete').click();
    await page.getByText(`Runner Manual${unique}`).last().click();
    await page.getByRole('button', { name: 'Save run' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    const eventRows = await (await api.get(`${BASE_URL}/api/events/${eventId}/measurements`)).json();
    expect(eventRows.map((m: { metric: string }) => m.metric)).toContain('DASH_40YD');
  });
});
