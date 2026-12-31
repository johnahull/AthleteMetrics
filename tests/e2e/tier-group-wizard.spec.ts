import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { connect } from './helpers/organization';

/**
 * The site admin's tier group wizard on the benchmarks page: one benchmark per tier, created together.
 * Only one test saves, because the API allows 10 benchmark creations per 15 minutes.
 */

const tag = Date.now().toString(36);
const groupName = `Wizard tiers ${tag}`;
const sport = { code: `WIZ_${tag.toUpperCase()}`, name: `Wizard sport ${tag}` };

test.beforeAll(async () => {
  const sql = connect();
  try {
    // No sports are seeded in CI
    await sql`INSERT INTO site_sports (code, name) VALUES (${sport.code}, ${sport.name}) ON CONFLICT DO NOTHING`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    await sql`DELETE FROM site_benchmarks WHERE name LIKE ${`${groupName}%`}`;
    await sql`DELETE FROM site_sports WHERE code = ${sport.code}`;
  } finally {
    await sql.end();
  }
});

test.beforeEach(async ({ page }) => {
  await loginAsDefaultUser(page);
  await page.goto('/benchmarks');
});

const dialog = (page: Page) => page.getByRole('dialog');
const button = (page: Page, name: string | RegExp) => dialog(page).getByRole('button', { name, exact: typeof name === 'string' });
const next = (page: Page) => button(page, /^Next/).click();
const atStep = (page: Page, step: number) => expect(dialog(page).getByText(`Step ${step} of 4`)).toBeVisible();

async function openWizard(page: Page, name: string) {
  await page.getByTestId('tier-group-wizard-button').click();
  await atStep(page, 1);
  await page.locator('#metric-select').click();
  await page.getByRole('option', { name: /FLY10_TIME\b|10-Yard Fly Time$/ }).first().click();
  await page.locator('#group-name').fill(name);
}

async function fillRange(page: Page, index: number, name: string, min: string, max: string) {
  await page.locator(`#tier-name-${index}`).fill(name);
  await page.locator(`#tier-min-${index}`).fill(min);
  await page.locator(`#tier-max-${index}`).fill(max);
}

test('a range tier group with filters is reviewed and created', async ({ page }) => {
  await openWizard(page, groupName);
  await next(page);
  await atStep(page, 2);
  await expect(button(page, /^Next/)).toBeDisabled();
  await fillRange(page, 0, 'Elite', '0.90', '1.00');
  await expect(button(page, /^Next/)).toBeDisabled();
  await fillRange(page, 1, 'Good', '1.01', '1.15');
  await button(page, /Add Tier/).click();
  await fillRange(page, 2, 'Average', '1.16', '1.30');
  await expect(dialog(page).getByText('3 / 10 tiers')).toBeVisible();

  // Going back keeps what was entered
  await button(page, /Back/).click();
  await expect(page.locator('#group-name')).toHaveValue(groupName);
  await next(page);
  await expect(page.locator('#tier-name-2')).toHaveValue('Average');

  await next(page);
  await atStep(page, 3);
  await page.locator('#gender-select').click();
  await page.getByRole('option', { name: 'Male', exact: true }).click();
  await page.locator('#age-min').fill('18');
  await page.locator('#age-max').fill('22');
  await page.locator('#level').fill('College');

  // A position needs its sport
  await page.locator('#position').fill('Forward');
  await expect(dialog(page).getByText('Select the sport of this position')).toBeVisible();
  await expect(button(page, /^Next/)).toBeDisabled();
  await page.locator('#sport-select').click();
  await page.getByRole('option', { name: sport.name }).click();
  await next(page);

  await atStep(page, 4);
  for (const text of [groupName, 'Filters Applied', 'Elite', 'Good', 'Average', 'College', sport.name, 'Forward']) {
    await expect(dialog(page).getByText(text).first()).toBeVisible();
  }
  const response = page.waitForResponse((r) => r.url().endsWith('/api/site-benchmarks/tier-group') && r.request().method() === 'POST');
  await button(page, 'Create Tier Group').click();
  const { benchmarks } = await (await response).json();
  expect(benchmarks).toHaveLength(3);
  expect(benchmarks[0]).toMatchObject({ metricCode: 'FLY10_TIME', tierName: 'Elite', gender: 'Male', ageMin: 18, ageMax: 22, sport: sport.code, position: 'Forward' });
  await expect(page.getByText('Created 3 benchmarks in tier group.').first()).toBeVisible();
  await expect(dialog(page)).toBeHidden();
});

test('a single-value type asks for one value per tier, and tiers are limited to 2 to 10', async ({ page }) => {
  await openWizard(page, 'Not saved');
  await page.locator('#comparison-operator').click();
  await page.getByRole('option', { name: /Lower is better/ }).click();
  await next(page);
  await expect(page.locator('#tier-min-0')).toHaveCount(0);
  for (const [i, value] of ['1.00', '1.10'].entries()) {
    await page.locator(`#tier-name-${i}`).fill(`Tier ${i + 1}`);
    await page.locator(`#tier-value-${i}`).fill(value);
  }
  await next(page);
  await next(page);
  await expect(dialog(page).getByText('≤ 1', { exact: true })).toBeVisible();
  await expect(dialog(page).getByText('≤ 1.1', { exact: true })).toBeVisible();

  await button(page, /Back/).click();
  await button(page, /Back/).click();
  for (let i = 2; i < 10; i++) await button(page, /Add Tier/).click();
  await expect(dialog(page).getByText('10 / 10 tiers')).toBeVisible();
  await expect(button(page, /Add Tier/)).toBeDisabled();
});

test('closing the wizard forgets what was entered', async ({ page }) => {
  await openWizard(page, 'Forgotten');
  await page.locator('#description').fill('Forgotten too');
  await button(page, 'Cancel').click();
  await expect(dialog(page)).toBeHidden();
  await page.getByTestId('tier-group-wizard-button').click();
  await expect(page.locator('#group-name')).toHaveValue('');
  await expect(page.locator('#description')).toHaveValue('');
});
