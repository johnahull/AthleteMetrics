/**
 * Result notes on the individual report (AM-FEAT-033): the status chip and automatic note, the coach editing them
 * inline, and the athlete reading them without an editor.
 */

import { test, expect, type Page } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';

const COACH_NOTE = 'Stay tall through the first three steps.';
const JUMP_NOTE = 'Soft, quiet landings today.';

test.describe('Result notes on the individual report (AM-FEAT-033)', () => {
  // One report, and every test builds on the notes the previous one left
  test.describe.configure({ mode: 'serial' });

  let world: World;
  let reportId = '';

  test.beforeAll(async ({ browser }) => {
    world = await createWorld('Result notes');
    // FLY10_TIME (about 1.1 s) against a 1.5 s target is past one typical error, so the chip is "Ahead".
    // VERTICAL_JUMP has no benchmark on the report, so it has no chip.
    let benchmarkId: string;
    const sql = connect();
    try {
      await sql`UPDATE organizations SET benchmarks_enabled = true WHERE id = ${world.org.id}`;
      [{ id: benchmarkId }] = await sql<Array<{ id: string }>>`
        INSERT INTO custom_benchmarks (organization_id, metric_code, name, benchmark_value, comparison_operator)
        VALUES (${world.org.id}, 'FLY10_TIME', 'Fly target', 1.5, 'lte') RETURNING id`;
      await sql`INSERT INTO organization_benchmarks (organization_id, benchmark_id, benchmark_type) VALUES (${world.org.id}, ${benchmarkId}, 'custom')`;
    } finally {
      await sql.end();
    }

    const context = await browser.newContext();
    const page = await context.newPage();
    await world.signIn(page, 'coach');
    const created = await api(page, 'post', '/api/reports', {
      name: `Result notes ${world.tag}`,
      organizationId: world.org.id,
      reportType: 'individual',
      config: {
        athleteId: world.users.athlete.id,
        timeframe: { type: 'preset', preset: 'all_time' },
        metrics: ['FLY10_TIME', 'VERTICAL_JUMP'],
        benchmarks: { custom: [benchmarkId] },
      },
    });
    reportId = created.reports[0].id;
    // An athlete reads a report only once it is shared with them
    await api(page, 'post', `/api/reports/${reportId}/share`, { athleteId: world.users.athlete.id });
    await context.close();
  });

  test.afterAll(async () => { await world?.remove(); });

  // The first table is the performance table: one row per metric
  const row = (page: Page, metric: RegExp) => page.getByRole('table').first().getByRole('row', { name: metric });
  const flyRow = (page: Page) => row(page, /10-Yard Fly/);
  const jumpRow = (page: Page) => row(page, /Vertical Jump/);
  const openReport = async (page: Page) => {
    await page.goto(`/reports/${reportId}`);
    await expect(flyRow(page).getByTestId('result-chip')).toBeVisible({ timeout: 20000 });
  };
  const noteField = (page: Page) => page.getByRole('textbox', { name: 'Result note for FLY10_TIME' });
  const editNote = async (page: Page) => {
    await flyRow(page).getByRole('button', { name: 'Edit note' }).click();
    await expect(noteField(page)).toBeVisible();
  };

  test.beforeEach(async ({ page }) => {
    await world.signIn(page, 'coach');
  });

  test('the coach sees the chip and the automatic note', async ({ page }) => {
    await openReport(page);
    await expect(flyRow(page).getByTestId('result-chip')).toHaveText('Ahead');
    await expect(flyRow(page).getByTestId('result-note-text')).toBeVisible();
    await expect(flyRow(page).getByRole('button', { name: 'Edit note' })).toBeVisible();
  });

  test('the coach edits the note inline and it persists after a reload', async ({ page }) => {
    await openReport(page);
    await editNote(page);
    await noteField(page).fill(COACH_NOTE);
    await flyRow(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(flyRow(page).getByTestId('result-note-text')).toHaveText(COACH_NOTE);

    await page.reload();
    await expect(flyRow(page).getByTestId('result-chip')).toBeVisible({ timeout: 20000 });
    await expect(flyRow(page).getByTestId('result-note-text')).toHaveText(COACH_NOTE);
  });

  test('"Not representative of this day" hides the chip and note; "Reset to automatic" brings them back', async ({ page }) => {
    await openReport(page);
    await editNote(page);
    await page.getByRole('checkbox', { name: 'Not representative of this day' }).click();
    await flyRow(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(flyRow(page).getByTestId('result-chip')).toHaveCount(0);
    await expect(flyRow(page).getByTestId('result-note-text')).toHaveCount(0);
    await expect(flyRow(page).getByTestId('result-note-hidden')).toBeVisible();

    await page.reload();
    await expect(flyRow(page).getByTestId('result-note-hidden')).toBeVisible({ timeout: 20000 });
    await expect(flyRow(page).getByTestId('result-chip')).toHaveCount(0);

    await editNote(page);
    await page.getByRole('button', { name: 'Reset to automatic' }).click();
    await expect(flyRow(page).getByTestId('result-chip')).toHaveText('Ahead');
    await expect(flyRow(page).getByTestId('result-note-text')).not.toHaveText(COACH_NOTE);
    await expect(flyRow(page).getByTestId('result-note-hidden')).toHaveCount(0);
  });

  test('a metric without a benchmark: the coach adds, edits and removes a note, with no chip', async ({ page }) => {
    await openReport(page);
    const jump = jumpRow(page);
    const field = page.getByRole('textbox', { name: 'Result note for VERTICAL_JUMP' });
    const save = async (text: string) => {
      await field.fill(text);
      await jump.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(jump.getByTestId('result-note-text')).toHaveText(text);
    };
    await jump.getByRole('button', { name: 'Add note' }).click();
    await save('First words.');
    await expect(jump.getByTestId('result-chip')).toHaveCount(0);

    await page.reload();
    await expect(jump.getByTestId('result-note-text')).toHaveText('First words.', { timeout: 20000 });
    await jump.getByRole('button', { name: 'Edit note' }).click();
    await expect(field).toHaveValue('First words.');
    await save('Second words.');

    await jump.getByRole('button', { name: 'Edit note' }).click();
    await jump.getByRole('button', { name: 'Remove note' }).click();
    await expect(jump.getByTestId('result-note-text')).toHaveCount(0);

    // Left in place for the read-only viewer below
    await jump.getByRole('button', { name: 'Add note' }).click();
    await save(JUMP_NOTE);
  });

  test('the athlete sees the chip and note but no editor', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await openReport(page);
    await expect(flyRow(page).getByTestId('result-chip')).toHaveText('Ahead');
    await expect(flyRow(page).getByTestId('result-note-text')).toBeVisible();
    await expect(page.getByTestId('result-note-editor')).toHaveCount(0);
    await expect(jumpRow(page).getByTestId('result-note-text')).toHaveText(JUMP_NOTE);
    await expect(page.getByRole('button', { name: /^(Edit|Add) note$/ })).toHaveCount(0);
  });
});
