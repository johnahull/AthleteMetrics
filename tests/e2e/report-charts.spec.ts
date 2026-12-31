import { readFileSync } from 'fs';
import { test, expect, type Download, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';
import { ownIp } from './helpers/own-ip';

/**
 * The charts of individual and team reports, on the report page, on the public link and in the PDF export.
 */

const METRICS = ['FLY10_TIME', 'VERTICAL_JUMP', 'AGILITY_505_M'];
const ALL_TIME = { type: 'preset', preset: 'all_time' };

let world: World;
let benchmarkIds: string[] = [];

test.beforeAll(async () => {
  world = await createWorld('Report charts', { athletes: 3 });
  const sql = connect();
  try {
    await sql`UPDATE organizations SET benchmarks_enabled = true WHERE id = ${world.org.id}`;
    // A third metric, so the radar has a shape
    for (const [i, { id }] of world.athletes.entries()) {
      for (const days of [5, 60]) {
        await sql`
          INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id, team_id, team_name_snapshot)
          VALUES (${id}, ${world.users.coach.id}, ${world.users.coach.id}, true, CURRENT_DATE - ${days}::int, 30, 'AGILITY_505_M', ${2.4 + i * 0.1 + days / 1000}, 's', ${world.org.id}, ${world.team.id}, ${world.team.name})`;
      }
    }
    // A three-tier benchmark on the vertical jump and one single target on the fly time
    const [{ group }] = await sql<Array<{ group: string }>>`SELECT gen_random_uuid() AS "group"`;
    const tiers = [['Elite', 1, 29, 40], ['Varsity', 2, 26, 29], ['JV', 3, 20, 26]] as const;
    for (const [name, order, min, max] of tiers) {
      const [row] = await sql<Array<{ id: string }>>`
        INSERT INTO custom_benchmarks (organization_id, metric_code, name, comparison_operator, min_value, max_value, tier_group_id, tier_order, tier_name)
        VALUES (${world.org.id}, 'VERTICAL_JUMP', ${`Jump ${name}`}, 'range', ${min}, ${max}, ${group}, ${order}, ${name}) RETURNING id`;
      benchmarkIds.push(row.id);
    }
    const [target] = await sql<Array<{ id: string }>>`
      INSERT INTO custom_benchmarks (organization_id, metric_code, name, benchmark_value, comparison_operator)
      VALUES (${world.org.id}, 'FLY10_TIME', 'Fly target', 1.2, 'lte') RETURNING id`;
    benchmarkIds.push(target.id);
    for (const [i, id] of benchmarkIds.entries()) {
      await sql`INSERT INTO organization_benchmarks (organization_id, benchmark_id, benchmark_type, display_order) VALUES (${world.org.id}, ${id}, 'custom', ${i})`;
    }
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => { await world?.remove(); });

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

/** Creates a report as the signed-in coach and returns its id. */
async function createReport(page: Page, reportType: 'individual' | 'team', config: object): Promise<string> {
  const athlete = world.athletes[0].id;
  const created = await api(page, 'post', '/api/reports', {
    name: `Charts ${reportType} ${world.tag}`,
    reportType,
    organizationId: world.org.id,
    config: {
      timeframe: ALL_TIME,
      metrics: METRICS,
      benchmarks: { custom: benchmarkIds },
      ...(reportType === 'individual' ? { athleteId: athlete, athleteIds: [athlete] } : { filters: { teamIds: [world.team.id] } }),
      ...config,
    },
  });
  return created.id ?? created.reports[0].id;
}

/** A public link for the report, opened by someone who is not signed in. */
async function openPublicLink(page: Page, reportId: string): Promise<Page> {
  const snapshot = await api(page, 'post', `/api/reports/${reportId}/snapshots`, { expirationDays: 7 });
  const context = await page.context().browser()!.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: ownIp() });
  const visitor = await context.newPage();
  await visitor.goto(`/public/reports/${snapshot.publicToken}`);
  return visitor;
}

async function expectPdf(download: Download) {
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  const content = readFileSync((await download.path())!);
  expect(content.subarray(0, 4).toString()).toBe('%PDF');
  expect(content.length).toBeGreaterThan(10_000);
}

const chart = (page: Page, name: string) => page.locator(`[data-report-chart="${name}"]`);

async function expectIndividualCharts(page: Page) {
  await expect(chart(page, 'radar')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('trend-section').locator('[data-chart-metric="FLY10_TIME"]')).toBeVisible();
  await expect(chart(page, 'dist:VERTICAL_JUMP')).toBeVisible();
}

async function expectTeamCharts(page: Page) {
  await expect(chart(page, 'tier:VERTICAL_JUMP')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('team-trend-section').locator('[data-chart-metric]').first()).toBeVisible();
  await expect(page.locator('[data-report-chart^="boxswarm:"]').first()).toBeVisible();
  await expect(page.locator('[data-report-chart^="leaderboard:"]').first()).toBeVisible();
  await expect(chart(page, 'tierDistribution')).toBeVisible();
}

test.describe('Individual report charts', () => {
  const charts = { radar: true, benchmarkStanding: true, trends: true, distribution: true };

  test('the report and its public link show the radar, trends and peer distribution', async ({ page }) => {
    const reportId = await createReport(page, 'individual', { charts, showTrends: true });
    await page.goto(`/reports/${reportId}`);
    await expectIndividualCharts(page);

    const visitor = await openPublicLink(page, reportId);
    await expectIndividualCharts(visitor);
    await expect(visitor.getByText(world.athletes[0].name).first()).toBeVisible();
    await expect(visitor.getByText('Performance Summary')).toBeVisible();
    await visitor.context().close();
  });

  test('a chart that is switched off is left out', async ({ page }) => {
    const reportId = await createReport(page, 'individual', { charts: { ...charts, distribution: false }, showTrends: true });
    await page.goto(`/reports/${reportId}`);
    await expect(page.getByTestId('trend-section')).toBeVisible({ timeout: 20_000 });
    await expect(chart(page, 'radar')).toBeVisible();
    await expect(chart(page, 'distribution')).toHaveCount(0);
  });
});

test.describe('Team report charts', () => {
  const charts = { benchmarkStanding: true, trends: true, boxSwarm: true, leaderboard: true, tierDistribution: true };

  test('the report and its public link show every chart and export a PDF', async ({ page }) => {
    // The browser draws every chart into the PDF, which takes long on a busy CI machine
    test.setTimeout(150_000);
    const pdfTimeout = { timeout: 60_000 };
    const reportId = await createReport(page, 'team', { charts });
    await page.goto(`/reports/${reportId}`);
    await expectTeamCharts(page);
    await page.getByRole('button', { name: /export pdf/i }).click();
    const [download] = await Promise.all([page.waitForEvent('download', pdfTimeout), page.getByRole('menuitem').first().click(pdfTimeout)]);
    await expectPdf(download);

    const visitor = await openPublicLink(page, reportId);
    await expectTeamCharts(visitor);
    const [publicDownload] = await Promise.all([
      visitor.waitForEvent('download', pdfTimeout),
      visitor.getByRole('button', { name: /download pdf/i }).first().click(),
    ]);
    await expectPdf(publicDownload);
    await visitor.context().close();
  });

  test('a chart that is switched off is left out', async ({ page }) => {
    const reportId = await createReport(page, 'team', { charts: { ...charts, tierDistribution: false } });
    await page.goto(`/reports/${reportId}`);
    await expect(page.locator('[data-report-chart^="leaderboard:"]').first()).toBeVisible({ timeout: 20_000 });
    await expect(chart(page, 'tierDistribution')).toHaveCount(0);
  });

  test('a metric explanation opens on the report, and the public link has the glossary', async ({ page }) => {
    const reportId = await createReport(page, 'team', {});
    await page.goto(`/reports/${reportId}`);
    const trigger = page.getByRole('button', { name: /Explanation for 10-Yard Fly/i }).first();
    await expect(trigger).toBeVisible({ timeout: 20_000 });
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText(/maximum velocity/i).first()).toBeVisible();

    const visitor = await openPublicLink(page, reportId);
    await expect(visitor.getByRole('heading', { name: /Glossary of metrics/i })).toBeVisible({ timeout: 20_000 });
    await visitor.context().close();
  });
});
