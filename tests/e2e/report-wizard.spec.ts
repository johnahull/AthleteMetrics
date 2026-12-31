import { test, expect, type Page } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';

/**
 * Creating team and individual reports with the wizard, and what it shows when its data is missing.
 * Templates and benchmark sets are in report-templates.spec.ts.
 */

let world: World;

test.beforeAll(async () => { world = await createWorld('Report wizard', { athletes: 3 }); });
test.afterAll(async () => { await world?.remove(); });
test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Create New Report' });
const next = (page: Page) => dialog(page).getByRole('button', { name: /^Next/ }).click();
const atStep = (page: Page, step: number) => expect(dialog(page).getByText(`Step ${step} of 8`)).toBeVisible();

async function openWizard(page: Page) {
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Create Report' }).click();
  await atStep(page, 1);
}

/** A team report up to the metric step (the athlete step is skipped for teams). */
async function toMetrics(page: Page, name: string) {
  await openWizard(page);
  await dialog(page).locator('label[for="team"]').click();
  await next(page);
  await dialog(page).getByLabel('Report Name *').fill(name);
  await next(page);
  await next(page); // timeframe
  await atStep(page, 5);
}

/** Clicks Create Report and returns what the page sent. */
async function create(page: Page) {
  const request = page.waitForRequest((r) => r.url().endsWith('/api/reports') && r.method() === 'POST');
  await dialog(page).getByRole('button', { name: 'Create Report' }).click();
  return (await request).postDataJSON();
}

test('a team report with a composite index ranks the athletes and is listed for the organization', async ({ page }) => {
  const name = `Wizard team ${world.tag}`;
  await toMetrics(page, name);
  await dialog(page).locator('#FLY10_TIME').click();
  await dialog(page).locator('#VERTICAL_JUMP').click();
  await next(page); // benchmarks
  await next(page); // filters
  await next(page);
  await atStep(page, 8);
  await dialog(page).locator('#enableCompositeIndex').click();
  for (const input of await dialog(page).getByPlaceholder('0.0').all()) await input.fill('0.5');

  const sent = await create(page);
  expect(sent).toMatchObject({
    name,
    reportType: 'team',
    organizationId: world.org.id,
    config: { metrics: ['FLY10_TIME', 'VERTICAL_JUMP'], compositeIndex: { enabled: true, weights: { FLY10_TIME: 0.5, VERTICAL_JUMP: 0.5 } } },
  });

  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}$/);
  const rankings = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Composite Score' }) });
  await expect(rankings.getByRole('row')).toHaveCount(world.athletes.length + 1);
  // The first athlete has the best time and the best jump
  await expect(rankings.getByRole('row').nth(1)).toContainText(world.athletes[0].name);

  await page.goto('/reports');
  await expect(page.getByText(name).first()).toBeVisible();
});

test('one individual report is created for each selected athlete, over a custom date range', async ({ page }) => {
  await openWizard(page);
  await dialog(page).locator('label[for="individual"]').click();
  await next(page);
  await dialog(page).getByRole('button', { name: 'Select All' }).click();
  await next(page);
  await dialog(page).getByLabel('Report Name *').fill(`Wizard individual ${world.tag}`);
  await next(page);
  await dialog(page).getByRole('radio', { name: 'Custom Date Range' }).click();
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  await dialog(page).getByLabel('Start Date').fill(day(120));
  await dialog(page).getByLabel('End Date').fill(day(0));
  await next(page);
  await dialog(page).locator('#VERTICAL_JUMP').click();
  await next(page);
  await next(page);
  await next(page);
  await expect(dialog(page).getByText('Individual Report', { exact: false }).first()).toBeVisible();

  const sent = await create(page);
  expect(sent.config.timeframe).toEqual({ type: 'custom', customStart: day(120), customEnd: day(0) });
  expect(sent.config.athleteIds.sort()).toEqual(world.athletes.map((a) => a.id).sort());

  await expect(page).toHaveURL(/\/reports\/multi\?ids=/);
  const names = new RegExp(world.athletes.map((a) => a.name).join('|'));
  const seen = new Set<string>();
  for (let i = 1; i <= world.athletes.length; i++) {
    await expect(page.getByText(`Athlete ${i} of ${world.athletes.length}`)).toBeVisible({ timeout: 20_000 });
    await expect(async () => {
      const name = (await page.getByText(names).first().innerText()).match(names)![0];
      expect(seen.has(name)).toBe(false);
      seen.add(name);
    }).toPass({ timeout: 20_000 });
    if (i < world.athletes.length) await page.getByRole('button', { name: 'Next Athlete' }).click();
  }
  const { reports } = await api(page, 'get', `/api/reports?organizationId=${world.org.id}&search=Wizard individual ${world.tag}`);
  expect(reports).toHaveLength(world.athletes.length);
});

test('Back keeps what was entered, and a report name is required', async ({ page }) => {
  await openWizard(page);
  await dialog(page).locator('label[for="team"]').click();
  await next(page);
  await atStep(page, 3);
  await expect(dialog(page).getByRole('button', { name: /^Next/ })).toBeDisabled();
  await dialog(page).getByLabel('Report Name *').fill('Kept name');
  await next(page);
  await atStep(page, 4);
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await expect(dialog(page).getByLabel('Report Name *')).toHaveValue('Kept name');
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await atStep(page, 1);
});

for (const [state, status, texts] of [
  ['fail to load', 500, ['Failed to load metrics', 'Failed to load benchmarks', /Failed to load teams/i]],
  ['are empty', 200, ['No metrics enabled for this organization', 'No enabled benchmarks available', /No teams/i]],
] as const) {
  test(`the metric, benchmark and filter steps say so when their lists ${state}`, async ({ page }) => {
    for (const path of ['**/api/organizations/*/metrics*', '**/api/organizations/*/benchmarks*', '**/api/teams?*']) {
      await page.route(path, (route) => route.fulfill({ status, json: status === 200 ? [] : { message: 'no' } }));
    }
    await toMetrics(page, 'Lists');
    await expect(dialog(page).getByText(texts[0])).toBeVisible({ timeout: 20_000 });
    await next(page);
    await expect(dialog(page).getByText(texts[1]).first()).toBeVisible({ timeout: 20_000 });
    await next(page);
    await expect(dialog(page).getByText(texts[2]).first()).toBeVisible({ timeout: 20_000 });
  });
}
