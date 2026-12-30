import { readFileSync } from 'fs';
import { test, expect, type Page } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';

/**
 * The coach's "copy for LLM" split button on an individual report.
 * The export route and its refusals are covered by tests/integration/llm-export.test.ts.
 */

let world: World;
let reportId = '';

test.beforeAll(async ({ browser }) => {
  world = await createWorld('LLM export');
  const context = await browser.newContext();
  const page = await context.newPage();
  await world.signIn(page, 'coach');
  const created = await api(page, 'post', '/api/reports', {
    name: `LLM export ${world.tag}`,
    reportType: 'individual',
    organizationId: world.org.id,
    config: { athleteId: world.users.athlete.id, timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME'] },
  });
  reportId = created.reports[0].id;
  await api(page, 'post', `/api/reports/${reportId}/share`, { athleteId: world.users.athlete.id });
  await context.close();
});

test.afterAll(async () => { await world?.remove(); });

async function openAsCoach(page: Page) {
  await world.signIn(page, 'coach');
  await page.goto(`/reports/${reportId}`);
  await expect(page.getByTestId('llm-export-copy')).toBeVisible({ timeout: 20_000 });
}

test('the coach copies the report as Markdown with the keyboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openAsCoach(page);
  const copy = page.getByTestId('llm-export-copy');
  await copy.focus();
  await page.keyboard.press('Enter');
  await expect(copy).toContainText('Copied');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain(world.users.athlete.name);
  expect(text).toMatch(/^#/);
  await expect(copy).not.toContainText('Copied', { timeout: 10_000 });
});

test('the coach downloads Markdown and JSON holding the report only', async ({ page }) => {
  await openAsCoach(page);
  const download = async (format: 'markdown' | 'json', extension: string) => {
    // A click on the previous menu while it is still closing does nothing
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.getByTestId('llm-export-menu').click();
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId(`llm-export-download-${format}`).click()]);
    expect(file.suggestedFilename()).toMatch(new RegExp(`^[a-z0-9-]+-\\d{4}-\\d{2}-\\d{2}\\.${extension}$`));
    return readFileSync((await file.path())!, 'utf-8');
  };
  expect(await download('markdown', 'md')).toContain(world.users.athlete.name);
  const json = JSON.parse(await download('json', 'json'));
  expect(json).toHaveProperty('report');
  expect(json).toHaveProperty('athlete.name');
  expect(json).toHaveProperty('metrics');
  // Nothing from outside the report, such as history, goals or wellness
  for (const key of ['currentSnapshot', 'measurementHistory', 'activeGoals', 'recentWellness']) expect(json).not.toHaveProperty(key);
});

test('the athlete reading the report gets no export button', async ({ page }) => {
  await world.signIn(page, 'athlete');
  await page.goto(`/reports/${reportId}`);
  await expect(page.getByRole('button', { name: /export pdf/i })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('llm-export-copy')).toHaveCount(0);
  await expect(page.getByTestId('llm-export-menu')).toHaveCount(0);
});
