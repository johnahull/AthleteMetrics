import { readFileSync } from 'fs';
import { test, expect, type Browser, type Page } from '@playwright/test';
import bcrypt from 'bcrypt';
import { loginWithCredentials } from './helpers/auth';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';
import { ownIp } from './helpers/own-ip';

/**
 * Sending reports to athletes (one, several, a whole team), what the athlete and their parent then see, and public links.
 * Who else is refused is covered by tests/integration/report-access.test.ts.
 */

const PARENT_PASSWORD = 'ParentPass-4821!';

let world: World;
let parent: { username: string };

test.beforeAll(async () => {
  world = await createWorld('Report sharing', { athletes: 3 });
  const username = `e2e_parent_${world.tag}`;
  const email = `${username}@example.com`;
  const sql = connect();
  try {
    const [user] = await sql<Array<{ id: string }>>`
      INSERT INTO users (username, password, first_name, last_name, full_name, emails, birth_date, is_email_verified)
      VALUES (${username}, ${await bcrypt.hash(PARENT_PASSWORD, 4)}, 'Pat', ${`W${world.tag}`}, ${`Pat W${world.tag}`}, ${[email]}, '1980-01-01', true)
      RETURNING id`;
    await sql`INSERT INTO parent_athlete_links (parent_email, parent_user_id, athlete_user_id, organization_id)
              VALUES (${email}, ${user.id}, ${world.users.athlete.id}, ${world.org.id})`;
  } finally {
    await sql.end();
  }
  parent = { username };
});

test.afterAll(async () => { await world?.remove(); });

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
});

/** Creates a report as the signed-in coach and returns its id. */
async function createReport(page: Page, name: string, athleteId?: string): Promise<string> {
  const created = await api(page, 'post', '/api/reports', {
    name,
    reportType: athleteId ? 'individual' : 'team',
    organizationId: world.org.id,
    config: {
      timeframe: { type: 'preset', preset: 'all_time' },
      metrics: ['FLY10_TIME', 'VERTICAL_JUMP'],
      ...(athleteId ? { athleteId, athleteIds: [athleteId] } : { filters: { teamIds: [world.team.id] } }),
    },
  });
  return created.id ?? created.reports[0].id;
}

/** A second browser, signed in as someone else or (without `signIn`) as nobody. */
async function otherPage(browser: Browser, signIn?: (page: Page) => Promise<unknown>): Promise<Page> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: ownIp() });
  const page = await context.newPage();
  if (signIn) {
    await signIn(page);
  }
  return page;
}

async function expectPdfFrom(page: Page, button: RegExp) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.getByRole('button', { name: button }).first().click()]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  expect(readFileSync((await download.path())!).subarray(0, 4).toString()).toBe('%PDF');
}

test('a coach sends a report; the athlete reads and downloads it, and their parent can open it', async ({ page, browser }) => {
  test.setTimeout(90_000); // two sign-ins and two PDFs drawn in the browser
  const name = `Send one ${world.tag}`;
  const reportId = await createReport(page, name, world.users.athlete.id);

  const athlete = await otherPage(browser, (p) => world.signIn(p, 'athlete'));
  await athlete.goto('/my-reports');
  await expect(athlete.getByRole('heading', { name: 'My Reports' })).toBeVisible();
  await expect(athlete.getByText('No reports yet')).toBeVisible();

  await page.goto(`/reports/${reportId}`);
  await page.getByTestId('send-to-athlete-button').click();
  await page.getByTestId('confirm-share-button').click();
  await expect(page.getByTestId('send-report-dialog')).toBeHidden({ timeout: 15_000 });
  await expect(page.getByText('Report sent successfully').first()).toBeVisible();

  await athlete.reload();
  const card = athlete.getByTestId('shared-report-card').filter({ hasText: name });
  await expect(card.getByTestId('new-report-badge')).toBeVisible();
  const sidebarLink = athlete.getByRole('link', { name: /My Reports/ }).first();
  await expect(sidebarLink).toContainText('1');

  await card.click();
  await expect(athlete).toHaveURL(/\/my-reports\/[0-9a-f-]+$/);
  await expect(athlete.getByText(world.users.athlete.name).first()).toBeVisible({ timeout: 30_000 });
  await expectPdfFrom(athlete, /export pdf/i);

  await athlete.goto('/my-reports');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('new-report-badge')).toHaveCount(0);
  await athlete.context().close();

  const parentPage = await otherPage(browser, (p) => loginWithCredentials(p, parent.username, PARENT_PASSWORD));
  await parentPage.goto(`/parent/children/${world.users.athlete.id}`);
  await parentPage.getByRole('tab', { name: /reports/i }).click();
  await expect(parentPage.getByText(name)).toBeVisible();
  const [reportTab] = await Promise.all([
    parentPage.context().waitForEvent('page'),
    parentPage.getByRole('button', { name: 'View' }).click(),
  ]);
  await expect(reportTab).toHaveURL(new RegExp(`/reports/${reportId}$`));
  await expect(reportTab.getByText(name).first()).toBeVisible({ timeout: 30_000 });
  await parentPage.context().close();
});

test('several individual reports are sent to their athletes at once, and only once', async ({ page }) => {
  const names = [1, 2].map((i) => `Bulk ${i} ${world.tag}`);
  const ids: string[] = [];
  for (const [i, name] of names.entries()) ids.push(await createReport(page, name, world.athletes[i + 1].id));
  const teamReport = await createReport(page, `Bulk team ${world.tag}`);

  await page.goto('/reports');
  await page.getByTestId('toggle-selection-mode').click();
  await expect(page.getByTestId(`select-report-${teamReport}`).first()).toBeDisabled();
  const select = async () => {
    for (const id of ids) await page.getByTestId(`select-report-${id}`).first().click();
    await expect(page.getByTestId('selection-action-bar')).toContainText('2 reports selected');
  };
  await select();
  await page.getByTestId('clear-selection').click();
  await expect(page.getByTestId('selection-action-bar')).toBeHidden();

  await select();
  await page.getByTestId('send-to-athletes-button').click();
  const dialog = page.getByTestId('bulk-distribute-dialog');
  for (const [i, id] of ids.entries()) {
    await expect(dialog.getByTestId(`distribute-row-${id}`)).toContainText(world.athletes[i + 1].name);
  }
  await dialog.getByTestId('confirm-distribute-button').click();
  await expect(dialog).toBeHidden();
  for (const name of names) {
    await expect(page.getByTestId(/^individual-report-/).filter({ hasText: name }).first()).toContainText(/Sent \w{3} \d/);
  }

  await page.getByTestId('toggle-selection-mode').click();
  await select();
  await page.getByTestId('send-to-athletes-button').click();
  for (const id of ids) await expect(dialog.getByTestId(`distribute-row-sent-${id}`)).toBeVisible();
  await expect(dialog.getByTestId('confirm-distribute-button')).toBeDisabled();
  await dialog.getByTestId('cancel-distribute-button').click();
  await expect(dialog).toBeHidden();
});

test('a team report is sent to the whole team, and nobody gets it twice', async ({ page }) => {
  const reportId = await createReport(page, `Team send ${world.tag}`);
  await page.goto(`/reports/${reportId}`);
  await page.getByTestId('send-to-athletes-button').click();
  const dialog = page.getByTestId('send-report-multi-dialog');
  await expect(dialog.getByTestId('confirm-multi-share-button')).toBeDisabled();
  await dialog.getByRole('button', { name: 'Select All' }).click();
  await dialog.getByTestId('confirm-multi-share-button').click();
  await expect(dialog).toBeHidden();

  await page.getByTestId('send-to-athletes-button').click();
  await expect(dialog.getByText('3 athletes already have this report')).toBeVisible();
  await dialog.getByRole('button', { name: 'Select All' }).click();
  await expect(dialog.getByTestId('confirm-multi-share-button')).toBeDisabled();
});

test('a public link shows the report as it was, counts views and stops working when revoked or expired', async ({ page, browser, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const athlete = world.athletes[2];
  const reportId = await createReport(page, `Public ${world.tag}`, athlete.id);
  await page.goto(`/reports/${reportId}`);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('No active share links')).toBeVisible();
  await dialog.getByRole('button', { name: 'Create Link' }).click();
  const link = dialog.locator('input[readonly]');
  await expect(link).toHaveValue(/\/public\/reports\/.+/);
  const url = await link.inputValue();
  const row = dialog.getByRole('row').nth(1);
  await row.getByRole('button').first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  const visitor = await otherPage(browser);
  await visitor.goto(url);
  await expect(visitor.getByText(athlete.name).first()).toBeVisible({ timeout: 20_000 });
  await expectPdfFrom(visitor, /download pdf/i);

  // A better result recorded afterwards is not in the frozen report
  await api(page, 'post', '/api/measurements', {
    userId: athlete.id, metric: 'VERTICAL_JUMP', value: 39.5, date: new Date().toISOString().slice(0, 10), teamId: world.team.id, organizationId: world.org.id,
  });
  await visitor.reload();
  await expect(visitor.getByText(athlete.name).first()).toBeVisible({ timeout: 20_000 });
  await expect(visitor.getByText(/39\.5/)).toHaveCount(0);

  await page.reload();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(row.getByRole('cell').nth(2)).toHaveText(/[1-9]/);
  await row.getByRole('button').last().click();
  await expect(dialog.getByText('No active share links')).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByText('This report link is invalid, expired, or has been revoked.')).toBeVisible({ timeout: 20_000 });

  const expired = await api(page, 'post', `/api/reports/${reportId}/snapshots`, { expirationDays: 1 });
  const sql = connect();
  try {
    await sql`UPDATE report_snapshots SET expires_at = now() - interval '1 minute' WHERE public_token = ${expired.publicToken}`;
  } finally {
    await sql.end();
  }
  await visitor.goto(`/public/reports/${expired.publicToken}`);
  await expect(visitor.getByText('This report link is invalid, expired, or has been revoked.')).toBeVisible({ timeout: 20_000 });
  await visitor.context().close();
});
