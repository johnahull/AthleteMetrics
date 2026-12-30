import { test, expect, Page } from '@playwright/test';
import { loginAsDefaultUser, loginWithCredentials, setCsrfHeader } from './helpers/auth';
import { createOwnOrganization, deactivateOrganization } from './helpers/organization';

/**
 * ROSTER AND CHECK-IN E2E Tests (AM-FEAT-038, acceptance scenarios 8 and 12)
 *
 * On a session that starts in a few minutes a coach adds athletes, ticks a missing waiver in the row, opens a card, checks in,
 * undoes it, adds a paused walk-up past the limit, removes one, adds a coach who trains, marks attendance done and reads the history. The
 * default E2E user must be a site admin: it creates the coach, athletes and session. Run locally until the E2E suite is
 * green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const PASSWORD = 'E2eCoachPass1!';

const localTime = (timeZone: string, date: Date) => {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(date).map((p) => [p.type, p.value]));
  return { sessionDate: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}`, hour: Number(part.hour) };
};

async function setup(page: Page) {
  await loginAsDefaultUser(page);

  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const org = await createOwnOrganization(`Speed Club ${tag}`);
  const post = async (url: string, data: object) => {
    const res = await page.request.post(`${BASE_URL}${url}`, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const username = `e2e_coach_${tag}`;
  await post(`/api/organizations/${org.id}/users`, { username, password: PASSWORD, firstName: 'Casey', lastName: `Coach${tag}`, emails: [`${username}@example.com`], role: 'coach' });
  const trainee = `e2e_trains_${tag}`;
  await post(`/api/organizations/${org.id}/users`, { username: trainee, password: PASSWORD, firstName: 'Tess', lastName: `Trains${tag}`, emails: [`${trainee}@example.com`], role: 'coach' });
  const athletes: Record<string, string> = {};
  for (const firstName of ['Ana', 'Ben', 'Cleo']) {
    athletes[firstName] = (await post('/api/athletes', { firstName, lastName: `Roster${tag}`, birthDate: '1995-04-01', status: 'active', organizationId: org.id })).id;
  }

  // In middle school, so not for this adult session
  await post('/api/athletes', { firstName: 'Dee', lastName: `Roster${tag}`, birthDate: `${new Date().getFullYear() - 13}-01-01`, status: 'active', organizationId: org.id });

  // A zone where it is daytime, so the session does not cross midnight
  const now = new Date();
  const timeZone = ['America/Chicago', 'Asia/Tokyo', 'Europe/London'].find((zone) => { const { hour } = localTime(zone, now); return hour >= 2 && hour < 21; })!;
  const settingsUrl = `${BASE_URL}/api/organizations/${org.id}/session-settings`;
  const { waiverCurrentVersion, waiverOldestAcceptedVersion, ...original } = await (await page.request.get(settingsUrl)).json();
  const enabled = await page.request.put(settingsUrl, { data: { ...original, sessionsEnabled: true, waiverRequired: true, timeZone } });
  expect(enabled.ok(), await enabled.text()).toBeTruthy();

  const start = localTime(timeZone, new Date(now.getTime() + 20 * 60_000));
  const location = await post(`/api/organizations/${org.id}/session-locations`, { publicArea: `E2E City ${tag}`, address: '1 Track Rd', mapUrl: null });
  const [session] = await post(`/api/organizations/${org.id}/sessions`, {
    name: `Roster ${tag}`, focus: null, levels: ['adult'], locationId: location.id, sessionDate: start.sessionDate, startTime: start.time,
    endTime: localTime(timeZone, new Date(now.getTime() + 80 * 60_000)).time, spots: 2, bookingMode: 'coach_assigned', hidden: true, publish: true,
  });
  const restore = () => deactivateOrganization(org.id);
  return { username, athletes, session, tag, orgId: org.id as string, restore };
}

test('a coach runs a session: roster, card, waiver, check-in, walk-up, removal, history', async ({ page }) => {
  const { username, athletes, session, tag, orgId, restore } = await setup(page);
  const name = (first: string) => `${first} Roster${tag}`;
  const add = async (first: string) => {
    await page.getByRole('button', { name: 'Add athlete' }).click();
    await page.getByLabel('Search athletes').fill(name(first));
    await page.getByRole('dialog').getByRole('button', { name: new RegExp(name(first)) }).click();
  };
  const row = (first: string) => page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Open card of ${name(first)}` }) }); // not a toast

  try {
    await loginWithCredentials(page, username, PASSWORD);
    await setCsrfHeader(page);
    await page.request.put(`${BASE_URL}/api/profile/onboarding-status`, { data: { completed: true } });
    await page.request.patch(`${BASE_URL}/api/organizations/${orgId}/athletes/${athletes.Cleo}/session-status`, { data: { paused: true } });

    // From the week to the roster
    await page.goto(`${BASE_URL}/sessions?week=${session.sessionDate}`);
    await expect(page.getByRole('listitem').filter({ hasText: session.name })).toContainText('0 of 2 booked');
    await page.getByRole('link', { name: session.name }).click();
    await expect(page.getByRole('heading', { name: session.name })).toBeVisible();
    await add('Ana');
    await expect(row('Ana')).toBeVisible();
    await add('Ben');
    await expect(row('Ben')).toBeVisible();
    await expect(page.getByText('2 of 2 booked · 2 missing waivers')).toBeVisible();

    // No waiver, no check-in; one tick in the row
    await expect(row('Ana')).toContainText('No waiver');
    await expect(row('Ana')).toContainText('No emergency contact');
    await expect(page.getByRole('button', { name: `Waiver needed for ${name('Ana')}` })).toBeVisible();
    await expect(row('Ana')).toContainText(/Current waiver: version \d+/);
    await row('Ana').getByRole('checkbox', { name: /Signed waiver on file/ }).click();
    await expect(page.getByText(`Waiver of ${name('Ana')} marked on file`, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `Check in ${name('Ana')}` })).toBeVisible();
    await page.getByRole('button', { name: `Open card of ${name('Ana')}` }).click();
    const card = page.getByRole('dialog').filter({ hasText: 'Tap a phone number to call.' });
    await expect(card).toContainText('April 1, 1995');
    await expect(card.getByRole('checkbox', { name: /Signed waiver on file/ })).toBeChecked();
    await card.getByRole('button', { name: 'Edit emergency contact' }).click();
    const safety = page.getByRole('dialog').filter({ hasText: "For this organization's coaches to use at sessions." });
    await safety.getByLabel('Emergency contact name').fill('Gran Example');
    await safety.getByLabel('Emergency contact phone').fill('512-555-0100');
    await safety.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(safety).toBeHidden();
    await expect(card.getByRole('link', { name: '512-555-0100' })).toHaveAttribute('href', 'tel:5125550100');
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card).toBeHidden();
    await expect(row('Ana')).not.toContainText('No waiver');
    await expect(row('Ana')).not.toContainText('No emergency contact');

    // Check in, undo, check in
    await page.getByRole('button', { name: `Check in ${name('Ana')}` }).click();
    await expect(row('Ana')).toContainText('Checked in');
    await page.getByRole('button', { name: `Undo check-in of ${name('Ana')}` }).click();
    await page.getByRole('button', { name: `Check in ${name('Ana')}` }).click();
    await expect(page.getByText('2 of 2 booked · 1 missing waiver')).toBeVisible();
    await expect(page.getByText('0 yes · 0 no · 2 no reply · 1 checked in')).toBeVisible();

    // A paused walk-up on a full session, after a warning
    await add('Cleo');
    await expect(page.getByRole('alert')).toContainText('The session is full.');
    await expect(page.getByRole('alert')).toContainText('The athlete is paused.');
    await page.getByRole('button', { name: 'Add anyway' }).click();
    await expect(row('Cleo')).toContainText('Paused');
    await page.getByRole('button', { name: `Remove ${name('Cleo')}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove athlete' }).click();
    await expect(row('Cleo')).toHaveCount(0);

    // A child fits none of the levels: the coach confirms, and the roster shows it
    await add('Dee');
    await expect(page.getByRole('alert')).toContainText('The athlete fits none of the levels of this session on that date.');
    await page.getByRole('button', { name: 'Add anyway' }).click();
    await expect(row('Dee')).toContainText('Other level');
    await expect(row('Dee')).toContainText('Middle school');
    await page.getByRole('button', { name: `Remove ${name('Dee')}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove athlete' }).click();
    await expect(row('Dee')).toHaveCount(0);

    // Another coach trains too. Without a date of birth the group is set on the profile first, by someone else
    const coach = page.getByRole('dialog').getByRole('button', { name: new RegExp(`Tess Trains${tag}`) });
    await page.getByRole('button', { name: 'Add athlete' }).click();
    await page.getByLabel('Search athletes').fill(`Tess Trains${tag}`);
    await coach.click();
    await page.getByRole('link', { name: 'Open profile' }).click();
    await page.getByLabel('Age group (no date of birth on file)').click();
    await page.getByRole('option', { name: 'Adult (18 and over)' }).click();
    await expect(page.getByTestId('athlete-session-card')).toContainText('Cleared');
    await page.goto(`${BASE_URL}/sessions/${session.id}`);
    await page.getByRole('button', { name: 'Add athlete' }).click();
    await page.getByLabel('Search athletes').fill(`Tess Trains${tag}`);
    await coach.click();
    await page.getByRole('button', { name: 'Add anyway' }).click(); // the session is full
    await expect(page.getByRole('button', { name: `Open card of Tess Trains${tag}` })).toBeVisible();
    await expect(page.getByText('Left the organization')).toHaveCount(0);
    await page.goto(`${BASE_URL}/profile`);
    await expect(page.getByTestId('athlete-session-card')).toContainText('Another coach or admin must change your status');
    await page.goto(`${BASE_URL}/sessions/${session.id}`);

    await page.getByRole('button', { name: 'Mark attendance done' }).click();
    await expect(page.getByRole('button', { name: 'Reopen attendance' })).toBeVisible();

    // The history on the profiles
    await page.goto(`${BASE_URL}/athletes/${athletes.Ana}`);
    await expect(page.getByTestId('athlete-session-card')).toContainText('Attended');
    await expect(page.getByTestId('athlete-session-card')).toContainText(`Checked in by Casey Coach${tag}`);
    await page.goto(`${BASE_URL}/athletes/${athletes.Cleo}`);
    await expect(page.getByTestId('athlete-session-card')).toContainText('Removed by coach');
  } finally {
    await restore();
  }
});
