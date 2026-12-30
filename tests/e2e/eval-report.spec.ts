/**
 * Eval report (AM-FEAT-019) from the coach's side: the per-athlete entry point, the selection dialog, preview, generate
 * and PDF, the optional share link, the remembered selection, result notes (AM-FEAT-033) and eval battery templates.
 * Only the default site metrics are used. Who else may read eval data is covered by
 * tests/integration/eval-report-access*.test.ts.
 */

import { test, expect, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';

const EVENT_DATE = new Date().toISOString().split('T')[0];
const SENIOR_YEAR = new Date().getFullYear() - 18;

let world: World;
let eventId = '';
const benchmarkIds: string[] = [];
const measuredAthlete = { id: '', name: '' };
const unmeasuredAthlete = { id: '', name: '' };

const readJson = (response: { json: () => Promise<any> }) => response.json();

async function openReportsTab(page: Page, eventId: string) {
  await page.goto(`/events/${eventId}`);
  await page.waitForSelector('[data-testid="tab-reports"]', { timeout: 15000 });
  await page.click('[data-testid="tab-reports"]');
  await expect(page.getByTestId('eval-reports-card')).toBeVisible();
}

async function openDialog(page: Page, athleteName: string) {
  await page.getByRole('button', { name: `Generate eval report for ${athleteName}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Headline metrics')).toBeVisible({ timeout: 15000 });
  return dialog;
}

test.describe('Eval report (AM-FEAT-019 P5)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    world = await createWorld('Eval report', { athletes: 2, measurements: false });
    Object.assign(measuredAthlete, { id: world.athletes[0].id, name: world.athletes[0].name });
    Object.assign(unmeasuredAthlete, { id: world.athletes[1].id, name: world.athletes[1].name });

    const sql = connect();
    try {
      // A high school senior, so the dialog opens with the Senior preset
      await sql`UPDATE users SET birth_date = ${`${SENIOR_YEAR}-02-10`}, graduation_year = ${SENIOR_YEAR + 18}, sports = ${['Soccer']}
                WHERE id = ${measuredAthlete.id}`;
      // "Average" rows the athlete's results compare against: the fly time is well ahead, the jump well behind
      for (const [metric, value, operator] of [['FLY10_TIME', 1.3, 'lte'], ['VERTICAL_JUMP', 24, 'gte']] as const) {
        const [row] = await sql<Array<{ id: string }>>`
          INSERT INTO site_benchmarks (metric_code, name, benchmark_value, comparison_operator, tier_name, gender, sport, level, age_min, age_max)
          VALUES (${metric}, ${`Average ${metric} ${world.tag}`}, ${value}, ${operator}, 'Average', 'Female', 'SOCCER', 'HS', 11, 18) RETURNING id`;
        benchmarkIds.push(row.id);
      }
    } finally {
      await sql.end();
    }

    const context = await browser.newContext();
    const page = await context.newPage();
    await world.signIn(page, 'coach');
    eventId = (await api(page, 'post', '/api/events', {
      name: `Eval event ${world.tag}`,
      startDate: `${EVENT_DATE}T12:00:00.000Z`,
      visibility: 'org_private',
      registrationMode: 'open',
      status: 'published',
      organizationId: world.org.id,
    })).id;
    const battery = await api(page, 'post', `/api/organizations/${world.org.id}/eval-templates`, {
      name: `Battery ${world.tag}`,
      sport: 'SOCCER',
      metrics: ['DASH_40', 'FLY_10', 'T_TEST', '505'].map((metricKey, displayOrder) => ({ metricKey, isRequired: true, displayOrder })),
    });
    await api(page, 'post', `/api/events/${eventId}/apply-eval-template`, { templateId: battery.id });
    await api(page, 'post', `/api/events/${eventId}/metrics`, { metricCode: 'VERTICAL_JUMP', isRequired: true });
    await api(page, 'post', `/api/events/${eventId}/registrations/bulk-add`, { userIds: [measuredAthlete.id], checkIn: true });
    const results = [['FLY10_TIME', 1.1], ['VERTICAL_JUMP', 20], ['DASH_40YD', 5.4]] as const;
    await api(page, 'post', `/api/events/${eventId}/measurements/bulk`, {
      measurements: results.map(([metric, value]) => ({ userId: measuredAthlete.id, metric, value, date: EVENT_DATE })),
    });
    await context.close();
  });

  test.afterAll(async () => {
    const sql = connect();
    try {
      for (const id of benchmarkIds) await sql`DELETE FROM site_benchmarks WHERE id = ${id}`;
    } finally {
      await sql.end();
    }
    await world?.remove();
  });

  test.beforeEach(async ({ page }) => {
    await world.signIn(page, 'coach');
  });

  test('offers "Generate eval report" only for athletes with measurements in the event', async ({ page }) => {
    await openReportsTab(page, eventId);

    await expect(page.getByRole('button', { name: `Generate eval report for ${measuredAthlete.name}` })).toBeVisible();
    await expect(page.getByRole('button', { name: `Generate eval report for ${unmeasuredAthlete.name}` })).toHaveCount(0);
  });

  test('opens with the preset and headline metrics from the defaults', async ({ page }) => {
    await openReportsTab(page, eventId);
    const dialog = await openDialog(page, measuredAthlete.name);

    // The athlete graduates this year: Senior
    await expect(dialog.getByRole('radio', { name: 'Senior' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Fly 10', exact: true })).toBeChecked();
    // Measured but not a headline metric: offered, unchecked
    await expect(dialog.getByRole('checkbox', { name: 'Hands-free jump height', exact: true })).not.toBeChecked();
    // Radar is off by default
    await expect(dialog.getByRole('switch', { name: 'Radar chart' })).not.toBeChecked();
  });

  test('switching the preset applies its defaults; choices can be changed; preview shows the report without saving', async ({ page }) => {
    await openReportsTab(page, eventId);
    const dialog = await openDialog(page, measuredAthlete.name);

    const college = dialog.getByRole('switch', { name: 'Show college standard gauge' });
    await expect(college).toBeChecked(); // Senior
    await dialog.getByRole('radio', { name: 'Middle school' }).click();
    await expect(college).not.toBeChecked();
    await dialog.getByRole('radio', { name: 'High school' }).click();
    await expect(college).not.toBeChecked();
    await dialog.getByRole('radio', { name: 'Senior' }).click();
    await expect(college).toBeChecked();

    await dialog.getByRole('checkbox', { name: 'Fly 10', exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'Hands-free jump height', exact: true }).click();
    await dialog.getByRole('radio', { name: 'Heavy' }).click();
    await dialog.getByRole('textbox', { name: /what we saw/i }).fill('Quick off the mark today.');
    await expect(dialog.getByText('25 / 2000')).toBeVisible();

    await dialog.getByRole('button', { name: 'Preview' }).click();
    const body = dialog.getByTestId('eval-report-body');
    await expect(body).toBeVisible();
    await expect(body.getByText('Hands-free jump height')).toBeVisible();
    await expect(body.getByText('Fly 10')).toHaveCount(0);
    await expect(body.getByText('Quick off the mark today.')).toBeVisible();
    await expect(body.getByText(/Load:\s*heavy/i)).toBeVisible();
    // Never any pre-test survey data in the report
    await expect(body.getByText(/sleep|soreness|stress|energy|cycle/i)).toHaveCount(0);

    // Nothing was saved by previewing
    const defaults = await readJson(
      await page.request.get(`/api/events/${eventId}/athletes/${measuredAthlete.id}/eval-report/defaults`)
    );
    expect(defaults.source).toBe('computed');
  });

  test('comparison is off by default: the preview shows Results with no strengths; switching it on brings the age-group gauges', async ({ page }) => {
    await openReportsTab(page, eventId);
    const dialog = await openDialog(page, measuredAthlete.name);

    const compare = dialog.getByRole('switch', { name: 'Compare to age group' });
    await expect(compare).not.toBeChecked();
    await expect(dialog.getByRole('switch', { name: 'Strengths and areas to develop' })).toBeEnabled();
    await expect(dialog.getByRole('switch', { name: 'Radar chart' })).toBeDisabled();

    await dialog.getByRole('button', { name: 'Preview' }).click();
    const body = dialog.getByTestId('eval-report-body');
    await expect(body.getByRole('heading', { name: 'Results' })).toBeVisible();
    await expect(body.getByText('How your athlete compares for their age')).toHaveCount(0);

    await compare.click();
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(body.getByText('How your athlete compares for their age')).toBeVisible();
  });

  test('generate saves the report, downloads a PDF and creates no share link', async ({ page }) => {
    await openReportsTab(page, eventId);
    const dialog = await openDialog(page, measuredAthlete.name);
    // A choice worth remembering: the jump instead of the fly
    await dialog.getByRole('checkbox', { name: 'Fly 10', exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'Hands-free jump height', exact: true }).click();
    await dialog.getByRole('textbox', { name: /what we saw/i }).fill('Remembered note.');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Generate report' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).subarray(0, 5).toString('latin1')).toBe('%PDF-');

    await expect(dialog.getByText('Report saved')).toBeVisible();
    const reportLink = dialog.getByRole('link', { name: /open saved report/i });
    const href = await reportLink.getAttribute('href');
    expect(href).toMatch(/^\/reports\/[\w-]+$/);
    const reportId = href!.split('/').pop()!;

    // The share link is optional and off by default: nothing exists until the coach asks
    await expect(dialog.getByText(/no link has been created/i)).toBeVisible();
    const snapshots = await readJson(await page.request.get(`/api/reports/${reportId}/snapshots`));
    expect(Array.isArray(snapshots) ? snapshots : snapshots.snapshots ?? []).toHaveLength(0);

    // The saved report opens
    await reportLink.click();
    await expect(page).toHaveURL(new RegExp(`/reports/${reportId}$`));
    await expect(page.getByTestId('eval-report-body')).toBeVisible();
  });

  test('"Create share link" is a separate, optional step', async ({ page }) => {
    await openReportsTab(page, eventId);
    const dialog = await openDialog(page, measuredAthlete.name);
    await dialog.getByRole('button', { name: 'Generate report' }).click();
    await expect(dialog.getByText('Report saved')).toBeVisible();
    const href = await dialog.getByRole('link', { name: /open saved report/i }).getAttribute('href');

    await dialog.getByRole('button', { name: /create share link/i }).click();
    await expect(page.getByText('Create New Share Link')).toBeVisible();
  });

  test('the last saved report for the athlete is the starting point next time, and the org remembers the selection', async ({ page }) => {
    await openReportsTab(page, eventId);
    const dialog = await openDialog(page, measuredAthlete.name);

    await expect(dialog.getByText(/last saved report/i)).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: 'Fly 10', exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('textbox', { name: /what we saw/i })).toHaveValue('Remembered note.');

    const settings = await readJson(await page.request.get(`/api/organizations/${world.org.id}/eval-report-settings`));
    expect(settings.lastSelection).toBeTruthy();
    expect(settings.lastSelection.metricKeys).not.toContain('FLY_10');
  });

  test('saves the event metrics as a template and creates a new event from it', async ({ page }) => {
    // Save as template from the Metrics tab
    await page.goto(`/events/${eventId}`);
    await page.waitForSelector('[data-testid="tab-metrics"]', { timeout: 15000 });
    await page.click('[data-testid="tab-metrics"]');
    await page.getByRole('button', { name: 'Save metrics as template' }).click();
    await page.getByLabel('Template name').fill(`Saved battery ${world.tag}`);
    await page.getByRole('button', { name: 'Save template' }).click();
    await expect(page.getByText('Template saved').first()).toBeVisible();

    const templates = await readJson(await page.request.get(`/api/organizations/${world.org.id}/eval-templates`));
    const saved = templates.find((t: { name: string }) => t.name === `Saved battery ${world.tag}`);
    expect(saved, 'the template exists').toBeTruthy();
    const metricCount = saved.metrics.length;
    expect(metricCount).toBe(5);

    // Create a new event from it
    await page.goto(`/events/new`);
    await page.getByLabel(/event name/i).fill(`Eval from template ${world.tag}`);
    await page.getByLabel(/start date/i).fill(EVENT_DATE);
    await page.getByRole('button', { name: /next/i }).click();
    await page.getByRole('button', { name: /next/i }).click();
    await page.getByRole('combobox', { name: /start from template/i }).click();
    await page.getByRole('option', { name: `Saved battery ${world.tag}` }).click();
    // The template's tests are in the list before the event exists, so the coach can adjust them
    await expect(page.getByText(`Selected Metrics (${metricCount})`)).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: /next/i }).click();
    await page.getByRole('button', { name: /publish event/i }).click();

    await expect(page).toHaveURL(/\/events\/[\w-]+$/, { timeout: 20000 });
    await expect(page.getByText(`created with ${metricCount} metrics`).first()).toBeVisible();

    await page.click('[data-testid="tab-metrics"]');
    await expect(page.getByText(`${metricCount} metrics configured`)).toBeVisible();
  });

  // AM-FEAT-033: status chip and one-line note per result
  test.describe('result notes (AM-FEAT-033)', () => {
    const COACH_NOTE = 'Keep the first three steps low and quick.';
    let reportId = '';

    test('coach writes one note and hides another; preview, generate and the saved report show them; the PDF downloads', async ({ page }) => {
      await openReportsTab(page, eventId);
      const dialog = await openDialog(page, measuredAthlete.name);

      // Start from a known selection: both benchmarked metrics on, comparison on (the dialog may open from the last saved report)
      for (const name of ['Fly 10', 'Hands-free jump height']) {
        const box = dialog.getByRole('checkbox', { name, exact: true });
        if (!(await box.isChecked())) await box.click();
      }
      const compare = dialog.getByRole('switch', { name: 'Compare to age group' });
      if (!(await compare.isChecked())) await compare.click();

      await dialog.getByRole('button', { name: 'Preview' }).click();
      const body = dialog.getByTestId('eval-report-body');
      await expect(body.getByTestId('eval-band-FLY10_TIME')).toHaveText('Ahead');
      await expect(body.getByTestId('eval-band-VERTICAL_JUMP')).toBeVisible();
      await expect(body.getByTestId('eval-note-FLY10_TIME')).toBeVisible(); // the automatic note

      // The group lists the results that have a chip
      const group = dialog.getByRole('group', { name: 'Result notes' });
      await expect(group).toBeVisible();
      await group.getByRole('textbox', { name: 'Note for Fly 10' }).fill(COACH_NOTE);
      await group.getByRole('checkbox', { name: /Not representative of this day: Hands-free jump height/ }).click();

      await dialog.getByRole('button', { name: 'Preview' }).click();
      await expect(body.getByTestId('eval-note-FLY10_TIME')).toHaveText(COACH_NOTE);
      await expect(body.getByTestId('eval-band-FLY10_TIME')).toBeVisible();
      await expect(body.getByTestId('eval-band-VERTICAL_JUMP')).toHaveCount(0);
      await expect(body.getByTestId('eval-note-VERTICAL_JUMP')).toHaveCount(0);

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        dialog.getByRole('button', { name: 'Generate report' }).click(),
      ]);
      const stream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      const pdf = Buffer.concat(chunks);
      expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
      expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(pdf.length).toBeGreaterThan(1000);

      await expect(dialog.getByText('Report saved')).toBeVisible();
      const href = await dialog.getByRole('link', { name: /open saved report/i }).getAttribute('href');
      reportId = href!.split('/').pop()!;

      await page.goto(`/reports/${reportId}`);
      const saved = page.getByTestId('eval-report-body');
      await expect(saved.getByTestId('eval-note-FLY10_TIME')).toHaveText(COACH_NOTE);
      await expect(saved.getByTestId('eval-band-FLY10_TIME')).toHaveText('Ahead');
      await expect(saved.getByTestId('eval-band-VERTICAL_JUMP')).toHaveCount(0);
      await expect(saved.getByTestId('eval-note-VERTICAL_JUMP')).toHaveCount(0);
    });
  });

  test('a non-writer cannot reach eval report data', async ({ page }) => {
    await world.signIn(page, 'athlete');
    const defaults = await page.request.get(`/api/events/${eventId}/athletes/${measuredAthlete.id}/eval-report/defaults`);
    expect(defaults.status()).toBe(404);
    await page.goto(`/events/${eventId}`);
    await expect(page.getByRole('heading', { name: `Eval event ${world.tag}` })).toBeVisible();
    await expect(page.getByTestId('eval-reports-card')).toHaveCount(0);
    await expect(page.getByText('Generate eval report')).toHaveCount(0);
  });
});
