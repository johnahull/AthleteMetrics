import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { createWorld, type World } from './helpers/world';
import { navigateTo } from './helpers/navigation';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Device Import E2E Tests
 *
 * Tests the Dashr timing gate data sync feature end-to-end:
 * - Device Import tab on Data Entry page (/data-entry?tab=device)
 * - Multi-session CSV handling
 * - Athlete matching and overrides
 * - Duplicate handling strategies
 * - Rollback from success summary
 * - Permission checks
 * - Frozen event button state
 *
 * These tests run against the staging/testing environment.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DASHR_CSV = path.join(__dirname, 'fixtures/csv-files/dashr-sample.csv');
const DASHR_MULTI_RUN_CSV = path.join(__dirname, 'fixtures/csv-files/dashr-multi-run.csv');

test.describe('Device Import — Data Entry Tab Flow', () => {

  test.beforeEach(async ({ page }) => {
    await loginAsDefaultUser(page);
  });

  test('should show Device Import tab on Data Entry page', async ({ page }) => {
    await navigateTo(page, '/data-entry?tab=device');

    // Should show the Device Import tab and content
    await expect(page.locator('[data-testid="device-import-tab"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('text=Import Device Data')).toBeVisible({ timeout: 10000 });

    // Should show the upload button
    await expect(page.locator('text=Upload Device File')).toBeVisible();
  });

  test('should redirect legacy /import/device URL to data entry tab', async ({ page }) => {
    await navigateTo(page, '/import/device');

    // Should redirect to data entry with device tab
    await page.waitForURL('**/data-entry?tab=device', { timeout: 10000 });
    await expect(page.locator('text=Import Device Data')).toBeVisible({ timeout: 10000 });
  });

  test('should open import dialog and show upload step', async ({ page }) => {
    await navigateTo(page, '/data-entry?tab=device');

    // Click the upload button to open dialog
    await page.click('text=Upload Device File');

    // Dialog should be visible with upload step
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });

    // Should show file drop zone or upload area
    await expect(
      page.locator('text=/drop.*file|choose.*file|select.*file|upload/i').first()
    ).toBeVisible({ timeout: 5000 });
  });

  test('a file with several sessions asks which one to review', async ({ page }) => {
    await navigateTo(page, '/data-entry?tab=device');
    await page.click('text=Upload Device File');
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[type="file"]').setInputFiles(DASHR_CSV);
    await dialog.getByRole('button', { name: 'Parse File' }).click();

    await expect(dialog.getByRole('heading', { name: 'Select Session' })).toBeVisible({ timeout: 15000 });
    await dialog.getByRole('radio').first().check();
    await dialog.getByRole('button', { name: /continue|next/i }).click();
    await expect(dialog.getByText('Review Athletes')).toBeVisible({ timeout: 15000 });
    await expect(dialog.getByTestId('session-date')).toBeVisible();
    await expect(dialog.getByRole('row').filter({ hasText: 'Christian' })).toBeVisible();
  });

  test('lists every run of a drill and marks the best values', async ({ page }) => {
    await navigateTo(page, '/data-entry?tab=device');

    await page.click('text=Upload Device File');
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });

    // One session, two 30 yd runs: A has the faster 30 yd, B the faster 10 / 20 yd gates
    await page.locator('input[type="file"]').setInputFiles(DASHR_MULTI_RUN_CSV);
    await page.locator('button:has-text("Parse File")').click();

    const dialog = page.locator('[role="dialog"]');
    await expect(dialog.getByText('Review Athletes')).toBeVisible({ timeout: 15000 });
    // 2 dash runs; the derived FLY10_TIME and FLY10_TIME_RI10 are not counted as runs
    await expect(dialog.getByText('2 runs', { exact: true })).toBeVisible();

    // Expand the athlete row
    await dialog.locator('tr', { hasText: 'Christian' }).getByRole('button').first().click();

    const group = dialog.getByTestId('runs-DASH_30YD');
    await expect(group.getByText('(2 runs)')).toBeVisible();
    await expect(group.getByText('14:00:00')).toBeVisible();
    await expect(group.getByText('14:05:00')).toBeVisible();
    // Best 30 yd (run A) + best 10 yd and 20 yd splits (run B)
    await expect(group.getByText('Best')).toHaveCount(3);
  });
});

// Two exports of one session that share the 09:10 run: the morning file has 09:00 and 09:10, the afternoon file 09:10
// and 14:00. Each run is a 30 yd dash with one 10 yd gate (drill row + 1 split row, no derived fly).
const OVERLAP_BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
// The upload is named after the athlete, so the test finds its own batches in the Import History list
const overlapFile = (name: string, lastName: string) => ({
  name: `${name}-${lastName}.csv`,
  mimeType: 'text/csv',
  buffer: Buffer.from(
    fs.readFileSync(path.join(__dirname, `fixtures/csv-files/${name}.csv`), 'utf8').replaceAll('E2E_LAST_NAME', lastName),
  ),
});

test.describe('Device Import — Duplicate strategy on overlapping imports', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsDefaultUser(page);
  });

  /** An athlete in the organization the Device Import tab imports into (the user's first organization) */
  async function createAthlete(page: Page) {
    const orgs = await (await page.request.get(`${OVERLAP_BASE_URL}/api/auth/me/organizations`)).json();
    const organizationId = orgs[0]?.organizationId;
    expect(organizationId, 'the test user needs an organization').toBeTruthy();
    const lastName = `Overlap${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const response = await page.request.post(`${OVERLAP_BASE_URL}/api/athletes`, {
      data: { firstName: 'Overlap', lastName, birthYear: 2008, sports: ['Football'], status: 'active', organizationId },
    });
    expect(response.ok()).toBeTruthy();
    const athlete = await response.json();
    return { id: athlete.id as string, lastName };
  }

  async function importFile(page: Page, file: ReturnType<typeof overlapFile>, strategy: 'skip' | 'replace') {
    await navigateTo(page, '/data-entry?tab=device');
    await page.click('text=Upload Device File');
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await page.locator('input[type="file"]').setInputFiles(file);
    await page.locator('button:has-text("Parse File")').click();
    await expect(dialog.getByText('Review Athletes')).toBeVisible({ timeout: 15000 });
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await dialog.getByLabel(strategy === 'skip' ? 'Skip duplicates' : 'Replace duplicates').check();
    await dialog.getByRole('button', { name: 'Import 1 Athlete' }).click();
    await expect(dialog.getByText('Import Complete')).toBeVisible({ timeout: 15000 });
    const count = async (label: string) =>
      Number(await dialog.getByText(label, { exact: true }).locator('xpath=preceding-sibling::div').textContent());
    return { created: await count('Created'), replaced: await count('Replaced'), skipped: await count('Skipped') };
  }

  /**
   * Runs each batch still stores, as the Import History list on the Device Import tab shows them ("N runs").
   * Read through the UI (GET /api/import/device/batches) rather than GET /api/measurements, whose per-IP limiter
   * the rest of the suite spends.
   */
  async function runsInHistory(page: Page, lastName: string) {
    await navigateTo(page, '/data-entry?tab=device');
    await page.getByText('Import History', { exact: true }).click();
    const runs = async (name: string) => {
      const row = page
        .locator('div.flex.items-center.justify-between')
        .filter({ has: page.getByText(`${name}-${lastName}.csv`, { exact: true }) });
      await expect(row).toHaveCount(1, { timeout: 10000 });
      return row.getByText(/^\d+ runs$/).textContent();
    };
    return { morning: await runs('dashr-overlap-morning'), afternoon: await runs('dashr-overlap-afternoon') };
  }

  test('skip: the second import adds only the new run time', async ({ page }) => {
    const athlete = await createAthlete(page);
    expect(await importFile(page, overlapFile('dashr-overlap-morning', athlete.lastName), 'skip')).toEqual({ created: 4, replaced: 0, skipped: 0 });

    // 09:10 is already imported (drill row + split skipped); 14:00 is added
    expect(await importFile(page, overlapFile('dashr-overlap-afternoon', athlete.lastName), 'skip')).toEqual({ created: 2, replaced: 0, skipped: 2 });
    // Morning batch keeps 09:00 and 09:10; afternoon batch stores only 14:00
    expect(await runsInHistory(page, athlete.lastName)).toEqual({ morning: '2 runs', afternoon: '1 runs' });
  });

  test('replace: only the rows of the same run time are replaced, the other morning run stays', async ({ page }) => {
    const athlete = await createAthlete(page);
    expect(await importFile(page, overlapFile('dashr-overlap-morning', athlete.lastName), 'replace')).toEqual({ created: 4, replaced: 0, skipped: 0 });

    // 09:10 replaced (drill row + split), 14:00 added, 09:00 untouched
    expect(await importFile(page, overlapFile('dashr-overlap-afternoon', athlete.lastName), 'replace')).toEqual({ created: 4, replaced: 2, skipped: 0 });
    // The morning batch still stores 09:00 only (its 09:10 run was replaced); the afternoon batch stores 09:10 and 14:00
    expect(await runsInHistory(page, athlete.lastName)).toEqual({ morning: '1 runs', afternoon: '2 runs' });
  });
});

test.describe('Device Import — Permission Checks', () => {
  let world: World;
  test.beforeAll(async () => {
    world = await createWorld('Device import', { measurements: false });
  });
  test.afterAll(async () => {
    await world.remove();
  });

  test('an athlete gets no Device Import tab, also with its URL', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await navigateTo(page, '/data-entry?tab=device');

    await expect(page.getByRole('heading', { name: 'Data Entry' })).toBeVisible();
    await expect(page.getByTestId('device-import-tab')).toHaveCount(0);
    await expect(page.getByText('Upload Device File')).toHaveCount(0);
  });
});

test.describe('Device Import — Error Handling', () => {

  test.beforeEach(async ({ page }) => {
    await loginAsDefaultUser(page);
  });

  test('should show error for invalid file type', async ({ page }) => {
    await navigateTo(page, '/data-entry?tab=device');

    // Open dialog
    await page.click('text=Upload Device File');
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });

    // Upload a CSV with non-Dashr format (general CSV, not device data)
    const invalidFile = path.join(__dirname, 'fixtures/csv-files/invalid-data.csv');
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(invalidFile);

    // Click the "Parse File" button to trigger parsing
    const parseButton = page.locator('button:has-text("Parse File")');
    await expect(parseButton).toBeVisible({ timeout: 5000 });
    await parseButton.click();

    // Should show error — either inline in the dialog or via toast notification.
    // The Dashr parser will reject this file because it doesn't match expected format.
    // Error appears as a toast with "Parse Failed" title and error description.
    await expect(page.getByText('Parse Failed', { exact: true })).toBeVisible({ timeout: 15000 });
  });
});
