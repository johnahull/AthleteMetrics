/**
 * E2E Tests for result notes on the individual report (AM-FEAT-033 PR 2: coach edits)
 *
 * Coverage: the status chip and the automatic note render, the coach edits the note inline (Edit note, type, Save),
 * it persists across a reload, "Not representative of this day" hides the chip, "Reset to automatic" brings the
 * automatic chip and note back, and a read-only viewer (the athlete) sees the chip and note but no editor.
 *
 * Test data is created through the API in beforeAll and removed in afterAll: a team, a measurement, a site benchmark row
 * (site-admin API; the default test user is a site admin) selected by the report as its comparison, and the report.
 * The athlete is the E2E athlete account when E2E_ATHLETE_USERNAME / E2E_ATHLETE_PASSWORD are set (it must be an
 * athlete in the coach's organization); otherwise a throw-away athlete is created and the viewer test is skipped.
 * The CI E2E suite is red (#490): run this spec locally.
 */

import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser, loginAsAthlete, setCsrfHeader } from './helpers/auth';
import { canTestRoleAuthorization } from './fixtures/test-users';

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const unique = Date.now().toString(36);
const TODAY = new Date().toISOString().split('T')[0];
const HAVE_ATHLETE_LOGIN = canTestRoleAuthorization('coach', 'athlete');
const COACH_NOTE = 'Stay tall through the first three steps.';

test.describe('Result notes on the individual report (AM-FEAT-033)', () => {
  test.describe.configure({ mode: 'serial' });

  let reportId = '';
  let benchmarkId = '';
  let measurementId = '';
  let createdAthleteId = '';
  let teamId = '';

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await loginAsDefaultUser(page);
      const api = page.request;
      const organizationId = (await (await api.get(`${BASE_URL}/api/auth/me/organizations`)).json())[0]?.organizationId;
      expect(organizationId, 'the test user needs an organization').toBeTruthy();

      let athleteId: string;
      if (HAVE_ATHLETE_LOGIN) {
        const athleteContext = await browser.newContext();
        const athletePage = await athleteContext.newPage();
        await loginAsAthlete(athletePage);
        const me = await (await athletePage.request.get(`${BASE_URL}/api/auth/me`)).json();
        athleteId = me.user?.id ?? me.id;
        await athleteContext.close();
      } else {
        const response = await api.post(`${BASE_URL}/api/athletes`, {
          data: {
            firstName: 'Notes',
            lastName: `Indiv${unique}`,
            fullName: `Notes Indiv${unique}`,
            emails: [`notes.${unique}@example.com`],
            birthDate: '2000-02-10',
            birthYear: 2000,
            graduationYear: 2022,
            gender: 'Female',
            sports: ['Soccer'],
          },
        });
        expect(response.ok(), `create athlete: ${await response.text()}`).toBeTruthy();
        athleteId = createdAthleteId = (await response.json()).id;
      }
      expect(athleteId, 'athlete id').toBeTruthy();

      // A team in the organization gives the measurement its organization context
      const team = await api.post(`${BASE_URL}/api/teams`, { data: { name: `E2E Notes Team ${unique}`, organizationId, level: 'Club' } });
      expect(team.ok(), `create team: ${await team.text()}`).toBeTruthy();
      teamId = (await team.json()).id;
      const member = await api.post(`${BASE_URL}/api/teams/${teamId}/members`, { data: { userId: athleteId } });
      expect(member.ok(), `add team member: ${await member.text()}`).toBeTruthy();

      // FLY10_TIME 1.2 s against a 1.5 s benchmark (lower is better): past one typical error, so the chip is "Ahead"
      const measurement = await api.post(`${BASE_URL}/api/measurements`, {
        data: { userId: athleteId, metric: 'FLY10_TIME', value: 1.2, units: 's', date: TODAY, age: 24, teamId },
      });
      expect(measurement.ok(), `create measurement: ${await measurement.text()}`).toBeTruthy();
      measurementId = (await measurement.json()).id;

      const benchmark = await api.post(`${BASE_URL}/api/benchmarks`, {
        data: {
          name: `E2E result-notes target ${unique}`,
          metricCode: 'FLY10_TIME',
          benchmarkValue: 1.5,
          comparisonOperator: 'lte',
          isActive: true,
        },
      });
      expect(benchmark.ok(), `create benchmark: ${await benchmark.text()}`).toBeTruthy();
      benchmarkId = (await benchmark.json()).id;

      const report = await api.post(`${BASE_URL}/api/reports`, {
        data: {
          name: `E2E Result Notes ${unique}`,
          organizationId,
          reportType: 'individual',
          config: {
            athleteId,
            timeframe: { type: 'preset', preset: 'all_time' },
            metrics: ['FLY10_TIME'],
            benchmarks: { site: [benchmarkId] },
          },
        },
      });
      expect(report.ok(), `create report: ${await report.text()}`).toBeTruthy();
      const created = await report.json();
      // An athleteId in the config comes back as a one-report batch
      reportId = created.id ?? created.reports?.[0]?.id;
      expect(reportId, `report id in ${JSON.stringify(created).slice(0, 300)}`).toBeTruthy();
    } finally {
      await context.close();
    }
  });

  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await loginAsDefaultUser(page);
      const api = page.request;
      if (reportId) await api.delete(`${BASE_URL}/api/reports/${reportId}`).catch(() => {});
      if (benchmarkId) await api.delete(`${BASE_URL}/api/benchmarks/${benchmarkId}`).catch(() => {});
      if (measurementId) await api.delete(`${BASE_URL}/api/measurements/${measurementId}`).catch(() => {});
      if (teamId) await api.delete(`${BASE_URL}/api/teams/${teamId}`).catch(() => {});
      if (createdAthleteId) await api.delete(`${BASE_URL}/api/athletes/${createdAthleteId}`).catch(() => {});
    } finally {
      await context.close();
    }
  });

  const openReport = async (page: Page) => {
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await expect(page.getByTestId('result-chip')).toBeVisible({ timeout: 20000 });
  };
  const noteField = (page: Page) => page.getByRole('textbox', { name: 'Result note for FLY10_TIME' });
  const editNote = async (page: Page) => {
    await page.getByRole('button', { name: 'Edit note' }).click();
    await expect(noteField(page)).toBeVisible();
  };

  test.beforeEach(async ({ page }) => {
    await loginAsDefaultUser(page);
  });

  test('the coach sees the chip and the automatic note', async ({ page }) => {
    await openReport(page);
    await expect(page.getByTestId('result-chip')).toHaveText('Ahead');
    await expect(page.getByTestId('result-note-text')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit note' })).toBeVisible();
  });

  test('the coach edits the note inline and it persists after a reload', async ({ page }) => {
    await openReport(page);
    await editNote(page);
    await noteField(page).fill(COACH_NOTE);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('result-note-text')).toHaveText(COACH_NOTE);

    await page.reload();
    await expect(page.getByTestId('result-chip')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('result-note-text')).toHaveText(COACH_NOTE);
  });

  test('"Not representative of this day" hides the chip and note; "Reset to automatic" brings them back', async ({ page }) => {
    await openReport(page);
    await editNote(page);
    await page.getByRole('checkbox', { name: 'Not representative of this day' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('result-chip')).toHaveCount(0);
    await expect(page.getByTestId('result-note-text')).toHaveCount(0);
    await expect(page.getByTestId('result-note-hidden')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('result-note-hidden')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('result-chip')).toHaveCount(0);

    await editNote(page);
    await page.getByRole('button', { name: 'Reset to automatic' }).click();
    await expect(page.getByTestId('result-chip')).toHaveText('Ahead');
    await expect(page.getByTestId('result-note-text')).not.toHaveText(COACH_NOTE);
    await expect(page.getByTestId('result-note-hidden')).toHaveCount(0);
  });

  test('a read-only viewer (the athlete) sees the chip and note but no editor', async ({ browser }) => {
    test.skip(!HAVE_ATHLETE_LOGIN, 'Needs an athlete login in the coach organization (E2E_ATHLETE_USERNAME / E2E_ATHLETE_PASSWORD)');
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await loginAsAthlete(page);
      await setCsrfHeader(page);
      await openReport(page);
      await expect(page.getByTestId('result-chip')).toHaveText('Ahead');
      await expect(page.getByTestId('result-note-text')).toBeVisible();
      await expect(page.getByTestId('result-note-editor')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Edit note' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
