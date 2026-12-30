import { readFileSync } from 'fs';
import { test, expect, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';

/**
 * The Reports tab of an event: quick team and individual reports, the list with its PDF, and a frozen event.
 * Eval reports are in eval-report.spec.ts.
 */

let world: World;
let eventId = '';

test.describe('Event reports', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    world = await createWorld('Event reports', { athletes: 2, measurements: false });
    const sql = connect();
    try {
      await sql`UPDATE organizations SET events_enabled = true WHERE id = ${world.org.id}`;
    } finally {
      await sql.end();
    }
    const context = await browser.newContext();
    const page = await context.newPage();
    await world.signIn(page, 'coach');
    const date = new Date().toISOString().slice(0, 10);
    eventId = (await api(page, 'post', '/api/events', {
      name: `Combine ${world.tag}`,
      startDate: `${date}T12:00:00.000Z`,
      visibility: 'org_private',
      registrationMode: 'open',
      status: 'published',
      organizationId: world.org.id,
    })).id;
    await api(page, 'post', `/api/events/${eventId}/metrics`, { metricCode: 'FLY10_TIME' });
    await api(page, 'post', `/api/events/${eventId}/registrations/bulk-add`, { userIds: world.athletes.map((a) => a.id), checkIn: true });
    await api(page, 'post', `/api/events/${eventId}/measurements/bulk`, {
      measurements: world.athletes.map((a, i) => ({ userId: a.id, metric: 'FLY10_TIME', value: 1.1 + i / 10, date })),
    });
    await context.close();
  });

  test.afterAll(async () => { await world?.remove(); });

  async function openReportsTab(page: Page) {
    await page.goto(`/events/${eventId}`);
    await page.getByTestId('tab-reports').click();
    await expect(page.getByRole('button', { name: /^Team Summary/ })).toBeVisible();
  }

  test('a team summary and individual reports are generated, listed, and downloaded', async ({ page }) => {
    await world.signIn(page, 'coach');
    await openReportsTab(page);
    await expect(page.getByText('No reports generated yet')).toBeVisible();

    await page.getByRole('button', { name: /^Team Summary/ }).click();
    await expect(page.getByText('Team Report Generated').first()).toBeVisible();

    await page.getByRole('button', { name: /^Individual/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Create Individual Reports' });
    await dialog.getByRole('checkbox', { name: 'Select all athletes' }).click();
    await dialog.getByRole('button', { name: `Generate ${world.athletes.length} Reports` }).click();
    await expect(dialog).toBeHidden();

    const views = page.getByRole('button', { name: /^View / });
    await expect(views).toHaveCount(1 + world.athletes.length);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /^Download .+ as PDF$/ }).first().click(),
    ]);
    expect(readFileSync((await download.path())!).subarray(0, 4).toString()).toBe('%PDF');

    await views.first().click();
    await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}$/);
  });

  test('a frozen event keeps its reports but takes no new ones', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await api(page, 'post', `/api/events/${eventId}/freeze`, { reason: 'Results are final' });
    await openReportsTab(page);
    await expect(page.getByText('This event is frozen.', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Team Summary/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: /^Individual/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: /^View / })).toHaveCount(1 + world.athletes.length);
  });
});
