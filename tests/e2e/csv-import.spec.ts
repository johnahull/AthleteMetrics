import { test, expect, type Page } from '@playwright/test';
import fs from 'fs';
import { api, createWorld, type World } from './helpers/world';

/** Import/Export tab: athlete and measurement CSVs, the preview before an import, and the template wizard. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('CSV', { measurements: false });
});

test.afterAll(async () => {
  await world.remove();
});

test.beforeEach(async ({ page }) => {
  await world.signIn(page, 'coach');
  await page.goto('/data-entry?tab=import');
});

const csv = (name: string, lines: string[]) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) });
const upload = (page: Page, file: ReturnType<typeof csv>) => page.getByTestId('csv-file-input').setInputFiles(file);

const athleteNames = async (page: Page) =>
  (await api<Array<{ fullName: string }>>(page, 'get', `/api/athletes?organizationId=${world.org.id}`)).map((a) => a.fullName);

async function chooseMeasurements(page: Page) {
  await page.getByTestId('select-import-type').click();
  await page.getByRole('option', { name: 'Measurements' }).click();
}

test('an athlete file asks before creating a new team, then creates team and athletes', async ({ page }) => {
  const team = `Imported ${world.tag}`;
  await upload(page, csv('athletes.csv', [
    'firstName,lastName,birthDate,gender,teamName',
    `Ivy,Imp${world.tag},2007-03-15,Female,${team}`,
    `Jo,Imp${world.tag},2006-07-22,Male,${team}`,
  ]));
  await page.getByTestId('csv-confirm-import').click();

  const confirm = page.getByRole('dialog', { name: /^Create Missing/ });
  await expect(confirm).toContainText(team);
  expect(await athleteNames(page)).not.toContain(`Ivy Imp${world.tag}`);
  await confirm.getByRole('button', { name: /create/i }).click();

  await expect(page.getByText(/^Processed 2 rows, 2 created\./).first()).toBeVisible();
  expect(await athleteNames(page)).toEqual(expect.arrayContaining([`Ivy Imp${world.tag}`, `Jo Imp${world.tag}`]));
});

test('a measurement file stores the good rows and lists the bad ones', async ({ page }) => {
  const [first, last] = world.athletes[0].name.split(' ');
  await chooseMeasurements(page);
  await upload(page, csv('measurements.csv', [
    'firstName,lastName,teamName,date,metric,value',
    `${first},${last},${world.team.name},2025-10-15,VERTICAL_JUMP,28.5`,
    `${first},${last},${world.team.name},not-a-date,VERTICAL_JUMP,30`,
  ]));
  await page.getByTestId('csv-confirm-import').click();

  await expect(page.getByText(/^Processed 2 rows, .*1 errors/).first()).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: /row 3/i })).toBeVisible();
  const rows = await api<Array<{ value: string }>>(
    page, 'get', `/api/measurements?athleteId=${world.athletes[0].id}&organizationId=${world.org.id}`);
  expect(rows.map((r) => Number(r.value))).toEqual([28.5]);
});

test('the column preview can be cancelled without importing anything', async ({ page }) => {
  await page.getByRole('checkbox', { name: /Preview & Map Columns/ }).check();
  await upload(page, csv('preview.csv', ['firstName,lastName,birthDate', `Kit,Prev${world.tag},2007-01-01`]));
  await page.getByTestId('csv-confirm-import').click();

  const mapping = page.getByRole('dialog', { name: 'Map CSV Columns to Fields' });
  await mapping.getByRole('button', { name: 'Continue to Preview' }).click();
  const preview = page.getByRole('dialog', { name: 'Preview Import Data' });
  await expect(preview).toContainText(`Prev${world.tag}`);
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  expect(await athleteNames(page)).not.toContain(`Kit Prev${world.tag}`);
});

// App bug: the chosen mapping never reaches the server (no code reads it), so a renamed column is not imported
test.fixme('columns with other names are imported as mapped', async ({ page }) => {
  await page.getByRole('checkbox', { name: /Preview & Map Columns/ }).check();
  await upload(page, csv('renamed.csv', ['Given,Family,birthDate', `Lee,Map${world.tag},2007-01-01`]));
  await page.getByTestId('csv-confirm-import').click();
  const mapping = page.getByRole('dialog', { name: 'Map CSV Columns to Fields' });
  for (const [column, field] of [['Given', 'First Name'], ['Family', 'Last Name']]) {
    await mapping.getByText(column, { exact: true }).locator('xpath=ancestor::div[contains(@class,"grid")][1]').getByRole('combobox').click();
    await page.getByRole('option', { name: field }).click();
  }
  await mapping.getByRole('button', { name: 'Continue to Preview' }).click();
  await page.getByRole('dialog', { name: 'Preview Import Data' }).getByRole('button', { name: /^Import / }).click();
  await expect.poll(() => athleteNames(page)).toContain(`Lee Map${world.tag}`);
});

test('the template wizard builds a measurement template for the chosen team and metric', async ({ page }) => {
  await page.getByTestId('button-template-wizard').click();
  const wizard = page.getByRole('dialog');
  await wizard.getByRole('button', { name: 'Import measurements' }).click();
  await wizard.getByText(world.team.name).click();
  await wizard.getByRole('button', { name: 'Next' }).click();
  // The common metrics come pre-selected
  await wizard.getByRole('button', { name: 'Clear All' }).click();
  await wizard.getByText('Vertical Jump', { exact: true }).click();
  await wizard.getByRole('button', { name: 'Next' }).click();

  const download = page.waitForEvent('download');
  await wizard.getByRole('button', { name: 'Download Template' }).click();
  const content = fs.readFileSync((await (await download).path())!, 'utf8');
  expect(content).toMatch(/^firstName,lastName,.*metric,value/m);
  expect(content).toContain('VERTICAL_JUMP');
  expect(content).not.toContain('FLY10_TIME');
  expect(content).toContain(world.team.name);
});
