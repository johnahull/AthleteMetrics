import { test, expect, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';
import { ownIp } from './helpers/own-ip';

/**
 * Coaching insights on a report, the coach's notes for the AI, and the organization's AI settings.
 * No AI provider is ever called: the generate route is stubbed.
 */

let world: World;
let reportId = '';
let teamReportId = '';

async function setAi(siteAdmin: boolean, org: boolean) {
  const sql = connect();
  try {
    await sql`UPDATE organizations SET ai_enabled_by_site_admin = ${siteAdmin}, ai_enabled = ${org} WHERE id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
}

test.describe('Coaching insights and coach notes', () => {
  // The AI switches of the organization are changed by some tests
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    world = await createWorld('Coach notes');
    await setAi(true, true);
    const context = await browser.newContext();
    const page = await context.newPage();
    await world.signIn(page, 'coach');
    const create = async (reportType: 'individual' | 'team') => {
      const created = await api(page, 'post', '/api/reports', {
        name: `Notes ${reportType} ${world.tag}`,
        reportType,
        organizationId: world.org.id,
        config: {
          ...(reportType === 'individual' ? { athleteId: world.users.athlete.id } : {}),
          timeframe: { type: 'preset', preset: 'all_time' },
          metrics: ['FLY10_TIME'],
        },
      });
      return (created.id ?? created.reports[0].id) as string;
    };
    reportId = await create('individual');
    teamReportId = await create('team');
    await context.close();
  });

  test.afterAll(async () => { await world?.remove(); });
  test.beforeEach(async ({ page }) => {
    await world.signIn(page, 'coach');
  });

  const notesUrl = (id: string) => `/api/reports/${id}/coach-notes`;
  const patchNotes = (page: Page) =>
    page.waitForResponse((r) => r.url().endsWith('/coach-notes') && r.request().method() === 'PATCH');

  async function openNotes(page: Page) {
    await page.goto(`/reports/${reportId}`);
    const toggle = page.getByRole('button', { name: 'Coach notes for the AI' });
    await expect(toggle).toBeVisible({ timeout: 20_000 });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(page.getByTestId('coach-notes-form')).toBeVisible();
  }

  async function save(page: Page) {
    const patch = patchNotes(page);
    await page.getByRole('button', { name: 'Save notes' }).click();
    expect((await patch).status()).toBe(200);
  }

  test('notes persist after a reload and Clear empties them', async ({ page }) => {
    await openNotes(page);
    await page.getByLabel('Goals').fill('Make varsity and run a sub 5.0 forty');
    await page.getByLabel('Season phase').selectOption('pre');
    await page.getByLabel('Sessions per week').fill('3');
    await page.getByLabel('Restriction area').fill('Left hamstring');
    await page.getByLabel('PT-cleared').click();
    await page.getByLabel('What I saw').fill('Strong start, upright in the last 10 yards');
    await save(page);

    await page.reload();
    // A report with notes opens the form already expanded
    await expect(page.getByTestId('coach-notes-form')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel('Goals')).toHaveValue('Make varsity and run a sub 5.0 forty');
    await expect(page.getByLabel('Season phase')).toHaveValue('pre');
    await expect(page.getByLabel('Sessions per week')).toHaveValue('3');
    await expect(page.getByLabel('Restriction area')).toHaveValue('Left hamstring');
    await expect(page.getByLabel('PT-cleared')).toBeChecked();
    await expect(page.getByLabel('What I saw')).toHaveValue('Strong start, upright in the last 10 yards');

    const patch = patchNotes(page);
    await page.getByRole('button', { name: 'Clear' }).click();
    expect((await patch).status()).toBe(200);
    await expect(page.getByLabel('Goals')).toHaveValue('');
    await expect(page.getByLabel('PT-cleared')).not.toBeChecked();
    expect((await api(page, 'get', `/api/reports/${reportId}`)).coachNotes ?? null).toBeNull();
  });

  test('an invalid value is explained and not saved', async ({ page }) => {
    await openNotes(page);
    let patched = false;
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().endsWith('/coach-notes')) patched = true;
    });
    await page.getByLabel('Sessions per week').fill('20');
    await page.getByRole('button', { name: 'Save notes' }).click();
    await expect(page.locator('#cn-sessions-err')).toBeVisible();
    expect(patched).toBe(false);
  });

  test('Generate saves unsaved notes before calling the AI, and shows what it returns', async ({ page }) => {
    const order: string[] = [];
    await page.route('**/api/reports/*/generate-insights', async (route) => {
      order.push('generate');
      // The page reloads the report afterwards, so the stubbed text has to be stored like a generated one
      await api(page, 'patch', route.request().url().replace('generate-insights', 'insights'), { coachingInsights: '## Snapshot\nStubbed insight.' });
      await route.fulfill({ json: { insights: '## Snapshot\nStubbed insight.', generatedAt: new Date().toISOString(), model: 'stub' } });
    });
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().endsWith('/coach-notes')) order.push('patch');
    });

    await openNotes(page);
    await page.getByLabel('Goals').fill('Unsaved goal before generating');
    await page.getByRole('button', { name: 'Generate Insights' }).click();
    await expect(page.getByText('Stubbed insight.')).toBeVisible();
    expect(order).toEqual(['patch', 'generate']);
    expect((await api(page, 'get', `/api/reports/${reportId}`)).coachNotes?.goals).toBe('Unsaved goal before generating');
  });

  test('a team report has no coach notes, and the API refuses them', async ({ page }) => {
    await page.goto(`/reports/${teamReportId}`);
    await expect(page.getByRole('button', { name: 'Generate Insights' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Coach notes for the AI' })).toHaveCount(0);
    expect((await page.request.patch(notesUrl(teamReportId), { data: { goals: 'x' } })).status()).toBe(400);
  });

  test('the athlete never receives the coach notes and cannot write them', async ({ page, browser }) => {
    await api(page, 'patch', notesUrl(reportId), { goals: 'Secret coach goal' });
    await api(page, 'post', `/api/reports/${reportId}/share`, { athleteId: world.users.athlete.id });

    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const athlete = await context.newPage();
    await world.signIn(athlete, 'athlete');
    const response = athlete.waitForResponse((r) => r.url().endsWith(`/api/reports/${reportId}`) && r.request().method() === 'GET');
    await athlete.goto(`/reports/${reportId}`);
    const body = await (await response).json();
    expect(body).not.toHaveProperty('coachNotes');
    expect(JSON.stringify(body)).not.toContain('Secret coach goal');
    await expect(athlete.getByText(world.users.athlete.name).first()).toBeVisible({ timeout: 20_000 });
    await expect(athlete.getByRole('button', { name: 'Coach notes for the AI' })).toHaveCount(0);
    expect((await athlete.request.patch(notesUrl(reportId), { data: { goals: 'hacked' } })).status()).toBe(403);
    await context.close();
  });

  test('with AI switched off a coach still writes insights by hand, and the public link shows them', async ({ page, browser }) => {
    await setAi(true, false);
    await page.goto(`/reports/${teamReportId}`);
    await page.getByRole('button', { name: 'Write Insights' }).click();
    await page.getByTestId('insights-editor').fill('Keep the first step low.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('insights-editor')).toBeHidden();
    await page.reload();
    await expect(page.getByText('Keep the first step low.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: /Generate|Regenerate/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Edit', exact: true }).last().click();
    await page.getByTestId('insights-editor').fill('Keep the first two steps low.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Keep the first two steps low.')).toBeVisible();

    const snapshot = await api(page, 'post', `/api/reports/${teamReportId}/snapshots`, { expirationDays: 1 });
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: ownIp() });
    const visitor = await context.newPage();
    await visitor.goto(`/public/reports/${snapshot.publicToken}`);
    await expect(visitor.getByText('Keep the first two steps low.')).toBeVisible({ timeout: 20_000 });
    await context.close();
  });

  test('the organization admin can switch AI on only when the site admin allows it', async ({ page }) => {
    await setAi(false, false);
    await world.signIn(page, 'org_admin');
    await page.goto(`/organizations/${world.org.id}/settings/admin`);
    await expect(page.getByText(/must be enabled by your administrator/)).toBeVisible({ timeout: 20_000 });
    const aiSwitch = page.getByRole('switch', { name: 'Enable Coaching Insights' });
    await expect(aiSwitch).toBeDisabled();

    await setAi(true, false);
    await page.reload();
    await expect(aiSwitch).toBeEnabled({ timeout: 20_000 });
    await aiSwitch.click();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Settings updated').first()).toBeVisible();
    await page.reload();
    await expect(aiSwitch).toBeChecked({ timeout: 20_000 });
  });

  test('the organization example analysis is saved, and limited to 1500 characters', async ({ page }) => {
    await setAi(true, true);
    await world.signIn(page, 'org_admin');
    await page.goto(`/organizations/${world.org.id}/settings/admin`);
    const field = page.getByLabel('Example analysis (your style)');
    await field.fill('a'.repeat(1490));
    await field.pressSequentially('b'.repeat(20));
    await expect(field).toHaveValue('a'.repeat(1490) + 'b'.repeat(10));
    await expect(page.getByText('1500 / 1500')).toBeVisible();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Settings updated').first()).toBeVisible();
    await page.reload();
    await expect(field).toHaveValue('a'.repeat(1490) + 'b'.repeat(10), { timeout: 20_000 });

    const tooLong = await page.request.patch(`/api/organizations/${world.org.id}/org-settings`, { data: { aiStyleExample: 'a'.repeat(1501) } });
    expect(tooLong.status()).toBe(400);
  });
});
