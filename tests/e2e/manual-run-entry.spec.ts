/**
 * E2E: adding a sprint run by hand, from the athlete profile, an event's results tab and the Run Entry tab of /data-entry.
 *
 * Needs a user who can manage an organization, and the DASH_40YD metric. The CI E2E suite is red (#490),
 * so run this spec locally. Set RUN_SCREENSHOTS=1 to refresh screenshots/manual-run-*.png.
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import { loginAsDefaultUser, setCsrfHeader } from './helpers/auth';

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const unique = Date.now().toString(36);
const today = new Date().toISOString().split('T')[0];
// The form's default date is the local day
const localToday = new Date().toLocaleDateString('en-CA');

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

/** Fills the run form inside `dialog`: the dialog by default, or the Run Entry tab panel */
async function fillRun(page: Page, finalTime: string, dialog: Locator = page.getByRole('dialog')) {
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

  test('saves runs from the Run Entry tab and clears the times between them', async ({ page }) => {
    await loginAsDefaultUser(page);
    await setCsrfHeader(page);
    const api = page.request;

    const athleteResponse = await api.post(`${BASE_URL}/api/athletes`, {
      data: {
        firstName: 'Runner', lastName: `Tab${unique}`, fullName: `Runner Tab${unique}`,
        emails: [`runner.tab.${unique}@example.com`], birthDate: '2008-02-10', birthYear: 2008, sports: ['Soccer'],
      },
    });
    expect(athleteResponse.ok(), await athleteResponse.text()).toBeTruthy();
    const athlete = await athleteResponse.json();

    await page.goto(`${BASE_URL}/data-entry`);
    await expect(page.getByRole('button', { name: 'Add Run' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Run Entry' }).click();
    await expect(page).toHaveURL(/tab=run/);
    const panel = page.getByRole('tabpanel');

    await panel.getByTestId('run-athlete').click();
    await page.getByText(`Runner Tab${unique}`).last().click();
    await fillRun(page, '5.1', panel);
    await shot(page, 'run-tab');
    await panel.getByRole('button', { name: 'Save run' }).click();

    // Times are cleared and the form is ready for the next run; the date and run type stay
    await expect(panel.getByLabel('Final time (s)')).toHaveValue('');
    await expect(panel.getByLabel('20 yd')).toHaveValue('');
    await expect(panel.getByLabel('Final time (s)')).toBeFocused();
    await expect(panel.getByLabel('Date')).toHaveValue(localToday);

    await fillRun(page, '5.0', panel);
    await panel.getByRole('button', { name: 'Save run' }).click();
    await expect(panel.getByLabel('Final time (s)')).toHaveValue('');

    const rows = await (await api.get(`${BASE_URL}/api/measurements?athleteId=${athlete.id}`)).json();
    const list = (Array.isArray(rows) ? rows : rows.measurements) as Array<{ metric: string; calculationMetadata?: { runId?: string } }>;
    const runIds = new Set(list.filter((m) => m.metric === 'DASH_40YD').map((m) => m.calculationMetadata?.runId));
    expect(runIds.size, 'two saves are two runs').toBe(2);
  });
});
