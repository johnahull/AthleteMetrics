import { test, expect, Page } from '@playwright/test';
import { loginAsDefaultUser, loginWithCredentials, setCsrfHeader } from './helpers/auth';

/**
 * PROGRAMS E2E Tests (AM-FEAT-038, acceptance scenarios for G1-G5, G8-G10, G14 and M6)
 *
 * A coach creates a program, enrolls one athlete, enrolls a second one on full dates (past the limit, skipped, another
 * time), renames and retires it, and deletes a draft. In a second program the coach changes an athlete's weekly times,
 * moves and ends a weekly time, adds a make-up date and removes the athlete. The default E2E user must be a site admin: it creates the coach,
 * athletes and location. Run locally until the E2E suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const PASSWORD = 'E2eCoachPass1!';
const WEEKS = 3;

const plus = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
/** The Monday of the week after next: no date is past in any time zone */
const START = (() => {
  const today = new Date().toISOString().slice(0, 10);
  return plus(today, 15 - (new Date(`${today}T00:00:00Z`).getUTCDay() || 7));
})();
const shown = (date: string) => `${new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })}, 5:00 PM`;

async function setup(page: Page) {
  await loginAsDefaultUser(page);
  const list = await page.request.get(`${BASE_URL}/api/organizations`);
  test.skip(!list.ok(), 'The default E2E user is not a site admin');
  const org = (await list.json()).find((o: any) => o.isActive !== false);
  test.skip(!org, 'No organization available');

  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const post = async (url: string, data: object) => {
    const res = await page.request.post(`${BASE_URL}${url}`, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const username = `e2e_coach_${tag}`;
  await post(`/api/organizations/${org.id}/users`, { username, password: PASSWORD, firstName: 'Casey', lastName: `Coach${tag}`, emails: [`${username}@example.com`], role: 'coach' });
  const athleteIds: string[] = [];
  for (const firstName of ['Ana', 'Ben']) {
    const athlete = await post('/api/athletes', { firstName, lastName: `Program${tag}`, birthDate: '1995-04-01', status: 'active', organizationId: org.id });
    athleteIds.push(athlete.id);
  }

  const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
  const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await (await page.request.get(settingsUrl)).json();
  const enabled = await page.request.put(settingsUrl, { data: { ...original, sessionsEnabled: true, timeZone: 'America/Chicago' } });
  expect(enabled.ok(), await enabled.text()).toBeTruthy();
  const area = `E2E City ${tag}`;
  const location = await post(`/api/organizations/${org.id}/session-locations`, { publicArea: area, address: '1 Track Rd', mapUrl: null });

  const restore = async () => {
    await page.context().clearCookies(); // still signed in as the coach
    await loginAsDefaultUser(page);
    for (let week = 0; week < WEEKS; week++) {
      const { sessions } = await (await page.request.get(`${BASE_URL}/api/organizations/${org.id}/sessions?week=${plus(START, 7 * week)}`)).json();
      for (const s of sessions.filter((s: any) => s.name.includes(tag))) await page.request.post(`${BASE_URL}/api/sessions/${s.id}/cancel`, { data: {} });
    }
    await page.request.post(`${BASE_URL}/api/session-locations/${location.id}/retire`, { data: {} });
    await page.request.put(settingsUrl, { data: { ...original, updatedAt: (await (await page.request.get(settingsUrl)).json()).updatedAt } });
  };
  return { username, tag, area, athleteIds, locationId: location.id as string, orgId: org.id as string, restore };
}

test('a coach creates a program, enrolls athletes, renames, retires and deletes', async ({ page }) => {
  const { username, tag, area, orgId, restore } = await setup(page);
  const name = `Founding ${tag}`;
  const dialog = page.getByRole('dialog');
  const fillTime = async (n: number, day: string) => {
    const time = page.getByRole('group', { name: `Weekly time ${n}` });
    await time.getByRole('combobox', { name: 'Day' }).click();
    await page.getByRole('option', { name: day }).click();
    await time.getByLabel('Start time').fill('17:00');
    await time.getByLabel('End time').fill('18:00');
    return time;
  };
  const checkDates = async (first: string) => {
    await page.getByRole('button', { name: 'Add athlete' }).click();
    await dialog.getByLabel('Search athletes').fill(`${first} Program${tag}`);
    await dialog.getByRole('button', { name: new RegExp(`${first} Program${tag}`) }).click();
    await dialog.getByLabel('Start date').fill(START);
    await dialog.getByRole('checkbox', { name: /Tuesday/ }).click();
    await dialog.getByRole('button', { name: 'Check dates' }).click();
  };

  try {
    await loginWithCredentials(page, username, PASSWORD);
    await setCsrfHeader(page);
    await page.request.put(`${BASE_URL}/api/profile/onboarding-status`, { data: { completed: true } });

    // Create
    await page.goto(`${BASE_URL}/sessions`);
    await page.getByRole('link', { name: 'Programs', exact: true }).click();
    await page.getByRole('link', { name: 'New program' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Length in weeks').fill(String(WEEKS));
    await page.getByRole('radio', { name: 'Adult (18 and over)' }).click();
    const first = await fillTime(1, 'Tuesday');
    await first.getByRole('combobox', { name: 'Location' }).click();
    await page.getByRole('option', { name: new RegExp(area) }).click();
    await first.getByLabel('Spots').fill('1');
    await page.getByRole('button', { name: 'Add weekly time' }).click();
    await fillTime(2, 'Thursday');
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByRole('heading', { name })).toBeVisible();

    // The first athlete gets every date
    await checkDates('Ana');
    await expect(dialog).toContainText(`Dates to book (${WEEKS})`);
    await dialog.getByRole('button', { name: /^Enroll/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Enrolled (1)' })).toBeVisible();

    // Every date is full for the second one: past the limit, skipped, another time that week
    await checkDates('Ben');
    await expect(dialog).toContainText(`Full dates (${WEEKS})`);
    const enroll = dialog.getByRole('button', { name: /^Enroll/ });
    await expect(enroll).toBeDisabled();
    const full = (week: number) => dialog.getByRole('radiogroup', { name: shown(plus(START, 7 * week + 1)) });
    await full(0).getByRole('radio', { name: 'Add past the limit' }).click();
    await full(1).getByRole('radio', { name: 'Skip this date' }).click();
    await full(2).getByRole('radio', { name: `Use ${shown(plus(START, 17))}` }).click();
    await enroll.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Enrolled (2)' })).toBeVisible();

    const booked = async (week: number) => {
      await page.goto(`${BASE_URL}/sessions?week=${plus(START, 7 * week)}`);
      return page.getByRole('listitem').filter({ hasText: name });
    };
    await expect(await booked(0)).toContainText('2 of 1 booked');
    await expect(await booked(1)).toContainText('1 of 1 booked');
    await expect(await booked(2)).toHaveCount(2);

    // Rename: the dates follow; the weekly times are changed on the program page
    await page.goto(`${BASE_URL}/programs`);
    await page.getByRole('link', { name }).click();
    await page.getByRole('link', { name: 'Edit' }).click();
    await expect(page.getByLabel('Length in weeks')).toBeDisabled();
    await page.getByLabel('Name', { exact: true }).fill(`Renamed ${tag}`);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('heading', { name: `Renamed ${tag}` })).toBeVisible();
    await page.goto(`${BASE_URL}/sessions?week=${START}`);
    await expect(page.getByRole('listitem').filter({ hasText: `Renamed ${tag}` })).toHaveCount(1);

    // Retire
    await page.goto(`${BASE_URL}/programs`);
    await page.getByRole('link', { name: `Renamed ${tag}` }).click();
    await page.getByRole('button', { name: 'Retire' }).click();
    await dialog.getByRole('button', { name: 'Retire program' }).click();
    await expect(page.getByRole('button', { name: 'Add athlete' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Enrolled (2)' })).toBeVisible();

    // A draft can be deleted
    const { weeklyTimes: [{ location }] } = (await (await page.request.get(`${BASE_URL}/api/organizations/${orgId}/programs`)).json()).find((p: any) => p.name === `Renamed ${tag}`);
    const draft = await page.request.post(`${BASE_URL}/api/organizations/${orgId}/programs`, { data: {
      name: `Draft ${tag}`, weeks: 1, ageGroup: 'youth', shownPublicly: false, publish: false,
      weeklyTimes: [{ dayOfWeek: 1, startTime: '09:00', endTime: '10:00', locationId: location.id, spots: 4 }],
    } });
    expect(draft.ok(), await draft.text()).toBeTruthy();
    await page.goto(`${BASE_URL}/programs/${(await draft.json()).id}`);
    await page.getByRole('button', { name: 'Delete' }).click();
    await dialog.getByRole('button', { name: 'Delete program' }).click();
    await expect(page.getByRole('heading', { name: 'Programs' })).toBeVisible();
    await expect(page.getByRole('link', { name: `Draft ${tag}` })).toHaveCount(0);
  } finally {
    await restore();
  }
});

test('a coach changes times, adds a make-up date and removes an athlete', async ({ page }) => {
  const { username, tag, athleteIds, locationId, orgId, restore } = await setup(page);
  const name = `Changing ${tag}`;
  const dialog = page.getByRole('dialog');
  const day = (week: number, weekday: number) => plus(START, 7 * week + weekday - 1);
  const text = (date: string) => shown(date).split(', 5:00')[0];
  const booked = (date: string) => page.request.get(`${BASE_URL}/api/organizations/${orgId}/sessions?week=${date}`).then((r) => r.json())
    .then(({ sessions }) => sessions.filter((s: any) => s.name === name && s.status === 'published' && s.bookedCount > 0).map((s: any) => s.sessionDate).sort());
  const act = async (of: string, item: string) => {
    await page.getByRole('button', { name: `Actions for ${of}` }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };

  try {
    await loginWithCredentials(page, username, PASSWORD);
    await setCsrfHeader(page);
    await page.request.put(`${BASE_URL}/api/profile/onboarding-status`, { data: { completed: true } });
    const post = async (url: string, data: object) => {
      const res = await page.request.post(`${BASE_URL}${url}`, { data });
      expect(res.ok(), await res.text()).toBeTruthy();
      return res.json();
    };
    const time = (dayOfWeek: number) => ({ dayOfWeek, startTime: '17:00', endTime: '18:00', locationId, spots: 4 });
    const { id } = await post(`/api/organizations/${orgId}/programs`, { name, weeks: WEEKS, ageGroup: 'adult', shownPublicly: false, publish: true, weeklyTimes: [time(2), time(4)] });
    const tuesday = (await (await page.request.get(`${BASE_URL}/api/programs/${id}`)).json()).weeklyTimes[0].id;
    const input = { athleteId: athleteIds[0], startDate: START, weeklyTimeIds: [tuesday] };
    const { planId } = await post(`/api/programs/${id}/enrollments/preview`, input);
    await post(`/api/programs/${id}/enrollments`, { ...input, planId, fullDates: {} });

    // Thursday instead of Tuesday from the second week
    await page.goto(`${BASE_URL}/programs/${id}`);
    await act(`Ana Program${tag}`, 'Change weekly times');
    await dialog.getByLabel('First day of the change').fill(day(1, 1));
    await dialog.getByRole('checkbox', { name: /Tuesday/ }).click();
    await dialog.getByRole('checkbox', { name: /Thursday/ }).click();
    await dialog.getByRole('button', { name: 'Check dates' }).click();
    await expect(dialog).toContainText(`No longer booked (${WEEKS - 1})`);
    await dialog.getByRole('button', { name: /^Save new times/ }).click();
    await expect(dialog).toBeHidden();
    expect([await booked(day(0, 1)), await booked(day(1, 1)), await booked(day(2, 1))]).toEqual([[day(0, 2)], [day(1, 4)], [day(2, 4)]]);

    // The Thursday time becomes Friday from the third week: the athlete moves with it
    await act('Thursday 5:00 PM', 'Change from a week');
    await dialog.getByLabel('From the week of').fill(day(2, 3));
    await dialog.getByRole('combobox', { name: 'Day' }).click();
    await page.getByRole('option', { name: 'Friday' }).click();
    await dialog.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(dialog).toContainText(`${text(day(2, 4))} moves to ${text(day(2, 5))}`);
    await dialog.getByRole('button', { name: 'Change weekly time' }).click();
    await expect(dialog).toBeHidden();
    expect(await booked(day(2, 1))).toEqual([day(2, 5)]);

    // The coach cancels the second week and adds a make-up on its Saturday
    const { sessions } = await (await page.request.get(`${BASE_URL}/api/organizations/${orgId}/sessions?week=${day(1, 1)}`)).json();
    await post(`/api/sessions/${sessions.find((s: any) => s.name === name && s.sessionDate === day(1, 4)).id}/cancel`, {});
    await page.reload();
    await page.getByRole('button', { name: /^Add make-up date for/ }).click();
    await dialog.getByLabel('Date', { exact: true }).fill(day(1, 6));
    await dialog.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(dialog).toContainText('Placed on it (1)');
    await dialog.getByRole('button', { name: 'Add make-up date' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: /^Add make-up date for/ })).toHaveCount(0);
    expect(await booked(day(1, 1))).toEqual([day(1, 6)]);

    // End the Tuesday time: nobody is on it any more
    await act('Tuesday 5:00 PM', 'End from a week');
    await dialog.getByLabel('From the week of').fill(day(1, 1));
    await dialog.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(dialog).toContainText('Dates to cancel');
    await dialog.getByRole('button', { name: 'End weekly time' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Actions for Tuesday 5:00 PM' })).toHaveCount(0);

    // Remove the athlete from the second week: the make-up goes too, the first week stays
    await act(`Ana Program${tag}`, 'Remove from program');
    await dialog.getByLabel('First day without the athlete').fill(day(1, 1));
    await dialog.getByRole('button', { name: 'Remove athlete' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/^Stop(s|ped) .*removed by a coach/)).toBeVisible();
    expect([await booked(day(0, 1)), await booked(day(1, 1)), await booked(day(2, 1))]).toEqual([[day(0, 2)], [], []]);
  } finally {
    await restore();
  }
});
