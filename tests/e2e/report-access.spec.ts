import { test, expect, type Browser, type Page } from '@playwright/test';
import { loginAsDefaultUser, loginWithCredentials } from './helpers/auth';

/**
 * REPORT ACCESS E2E (fix/report-access)
 *
 * Team and individual reports are readable only by writers of the report's organization, the report's creator, an
 * athlete it was shared with, or the linked parent of that athlete. This checks that the two legitimate non-coach
 * paths still work end to end:
 * - the athlete opens a report shared with them (/my-reports/:shareId) and downloads its PDF
 * - their linked parent opens the same report from the child detail page (/reports/:id in a new tab)
 * The 404s for everyone else are covered by tests/integration/report-access.test.ts.
 *
 * Needs a real athlete and a parent linked to them (verified email, active link), which cannot be created through
 * the API: set E2E_ATHLETE_USERNAME / E2E_ATHLETE_PASSWORD and E2E_PARENT_USERNAME / E2E_PARENT_PASSWORD, otherwise
 * the test is skipped. The default user (a site admin) creates and shares the report.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const athlete = { username: process.env.E2E_ATHLETE_USERNAME, password: process.env.E2E_ATHLETE_PASSWORD };
const parent = { username: process.env.E2E_PARENT_USERNAME, password: process.env.E2E_PARENT_PASSWORD };

async function newPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  return context.newPage();
}

test.describe('Report access for athletes and parents', () => {
  test.skip(!athlete.username || !athlete.password || !parent.username || !parent.password,
    'Set E2E_ATHLETE_* and E2E_PARENT_* (a parent linked to that athlete)');

  test('the athlete opens a shared report and downloads it; the linked parent opens it too', async ({ browser }) => {
    // The athlete's id and organization
    const athletePage = await newPage(browser);
    await loginWithCredentials(athletePage, athlete.username!, athlete.password!);
    const me = await (await athletePage.request.get(`${BASE_URL}/api/auth/me`)).json();
    const athleteId: string = me.user?.id ?? me.id;
    const organizationId: string = me.user?.primaryOrganizationId ?? me.primaryOrganizationId;
    expect(athleteId).toBeTruthy();
    expect(organizationId).toBeTruthy();

    // A coach-side user creates an individual report about the athlete and shares it
    const coachPage = await newPage(browser);
    await loginAsDefaultUser(coachPage);
    const name = `Access E2E ${Date.now().toString(36)}`;
    const created = await coachPage.request.post(`${BASE_URL}/api/reports`, {
      data: {
        name, organizationId, reportType: 'individual',
        config: { athleteIds: [athleteId], timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME', 'VERTICAL_JUMP'] },
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const body = await created.json();
    const report = body.reports?.[0] ?? body;
    const shared = await coachPage.request.post(`${BASE_URL}/api/reports/${report.id}/share`, { data: { athleteId } });
    expect(shared.ok(), await shared.text()).toBeTruthy();

    try {
      // Athlete: My Reports -> the report renders their own data -> PDF download
      await athletePage.goto(`${BASE_URL}/my-reports`);
      await athletePage.getByText(report.name).first().click();
      await expect(athletePage).toHaveURL(/\/my-reports\/[0-9a-f-]+$/);
      await expect(athletePage.getByRole('button', { name: /export pdf/i })).toBeVisible({ timeout: 30000 });
      await expect(athletePage.getByText(/failed to load report/i)).toHaveCount(0);
      const [download] = await Promise.all([
        athletePage.waitForEvent('download'),
        athletePage.getByRole('button', { name: /export pdf/i }).click(),
      ]);
      expect(download.suggestedFilename()).toMatch(/\.pdf$/);

      // Parent: child detail -> Reports tab -> View opens /reports/:id in a new tab
      const parentPage = await newPage(browser);
      await loginWithCredentials(parentPage, parent.username!, parent.password!);
      await parentPage.goto(`${BASE_URL}/parent/children/${athleteId}`);
      await parentPage.getByRole('tab', { name: /reports/i }).click();
      const row = parentPage.locator('div', { hasText: report.name }).filter({ has: parentPage.getByRole('button', { name: 'View' }) }).last();
      const [reportTab] = await Promise.all([
        parentPage.context().waitForEvent('page'),
        row.getByRole('button', { name: 'View' }).click(),
      ]);
      await reportTab.waitForLoadState('domcontentloaded');
      await expect(reportTab).toHaveURL(new RegExp(`/reports/${report.id}$`));
      await expect(reportTab.getByText(/failed to load report/i)).toHaveCount(0);
      await expect(reportTab.getByText(report.name).first()).toBeVisible({ timeout: 30000 });
    } finally {
      await coachPage.request.delete(`${BASE_URL}/api/reports/${report.id}`);
    }
  });
});
