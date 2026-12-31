/**
 * E2E Tests for the site admin "AI insights prompt" card on /admin.
 *
 * Coverage:
 * 1. Site admin edits a tone field, saves, reloads: the value persists
 * 2. Reset to default clears the field; saving stores nothing for it
 * 3. Role over 200 characters and a 6-line checklist are blocked
 * 4. "Show assembled system prompt" reveals the read-only system prompt
 * 5. An org admin is redirected away from /admin
 * 6. The org admin's own wording, on an organization of this spec's own; a coach is refused
 *
 * No AI provider is called (no generation is triggered).
 */

import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

test.use({ storageState: { cookies: [], origins: [] } });

/** The configured admin account; its onboarding tour would intercept clicks on a first login. */
async function loginAsSiteAdmin(page: Page) {
  await loginAsDefaultUser(page);
  await page.request.put('/api/profile/onboarding-status', { data: { completed: true } });
}

let world: World;

test.beforeAll(async () => {
  world = await createWorld('AI Wording', { athletes: 1, measurements: false });
});

test.afterAll(async () => {
  if (world) await world.remove();
});

const TONE = 'Keep it warm and short. Celebrate small wins.';

test.describe('Site admin AI insights prompt', () => {
  test.describe.configure({ mode: 'serial' });

  let originalOverrides: unknown = null;

  async function openCard(page: Page) {
    await page.goto(`/admin`);
    await expect(page.getByText('AI insights prompt', { exact: true })).toBeVisible({ timeout: 20000 });
    // The defaults load after the card: wait for the placeholder so the page is settled
    await expect(page.getByRole('textbox', { name: 'Parent tone' })).toHaveAttribute('placeholder', /\S{10}/, { timeout: 20000 });
  }

  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await loginAsSiteAdmin(page);
    originalOverrides = (await (await page.request.get(`/api/site-settings`)).json()).aiPromptOverrides ?? null;
    await ctx.close();
  });

  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await loginAsSiteAdmin(page);
    await page.request.patch(`/api/site-settings`, { data: { aiPromptOverrides: originalOverrides ?? {} } });
    await ctx.close();
  });

  test('site admin saves a tone, reloads and sees it persisted', async ({ page }) => {
    await loginAsSiteAdmin(page);
    await openCard(page);
    await expect(page.getByText('Changes apply to all organizations immediately')).toBeVisible();

    await page.getByRole('textbox', { name: 'Parent tone' }).fill(TONE);
    await page.getByRole('button', { name: 'Save prompt' }).click();
    await expect(page.getByText('AI prompt updated').first()).toBeVisible();

    await page.reload();
    await openCard(page);
    await expect(page.getByRole('textbox', { name: 'Parent tone' })).toHaveValue(TONE);
    await expect(page.getByText(`${TONE.length} / 1500`)).toBeVisible();
  });

  test('a field over 1500 characters is blocked with a message', async ({ page }) => {
    await loginAsSiteAdmin(page);
    await openCard(page);
    await page.getByRole('textbox', { name: 'Coach tone' }).fill('a'.repeat(1501));
    await page.getByRole('button', { name: 'Save prompt' }).click();
    await expect(page.getByText(/must be 1500 characters or less/)).toBeVisible();
  });

  test('Role over 200 characters and a 6-line checklist are blocked with the field limits', async ({ page }) => {
    await loginAsSiteAdmin(page);
    await openCard(page);
    await page.getByRole('textbox', { name: 'Role' }).fill('r'.repeat(201));
    await expect(page.getByText('201 / 200')).toBeVisible();
    await page.getByRole('textbox', { name: 'Analysis checklist' }).fill('a\nb\nc\nd\ne\nf');
    await page.getByRole('button', { name: 'Save prompt' }).click();
    await expect(page.getByText('Role must be 200 characters or less')).toBeVisible();
    await expect(page.getByText(/needs exactly 7 lines/)).toBeVisible();
  });

  test('reset to default clears the field and saving persists the default', async ({ page }) => {
    await loginAsSiteAdmin(page);
    await openCard(page);
    await expect(page.getByRole('textbox', { name: 'Parent tone' })).toHaveValue(TONE);

    await page.getByRole('button', { name: 'Reset Parent tone to default' }).click();
    await expect(page.getByRole('textbox', { name: 'Parent tone' })).toHaveValue('');
    await page.getByRole('button', { name: 'Save prompt' }).click();
    await expect(page.getByText('AI prompt updated').first()).toBeVisible();

    await page.reload();
    await openCard(page);
    await expect(page.getByRole('textbox', { name: 'Parent tone' })).toHaveValue('');
  });

  test('assembled system prompt is shown read-only on demand', async ({ page }) => {
    await loginAsSiteAdmin(page);
    await openCard(page);
    const preview = page.getByTestId('ai-system-prompt-preview');
    await expect(preview).toBeHidden();
    await page.getByRole('button', { name: 'Show assembled system prompt' }).click();
    await expect(preview).toBeVisible();
    // The role in force: the saved override if there is one, else the default shown as the placeholder
    const roleBox = page.getByRole('textbox', { name: 'Role' });
    const role = (await roleBox.inputValue()) || (await roleBox.getAttribute('placeholder')) || '';
    expect(role.length).toBeGreaterThan(10);
    await expect(preview).toContainText(role);
    await expect(page.getByText(/part of the user message/)).toBeVisible();
  });

  test('org admin cannot reach the card', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await page.goto(`/admin`);
    await expect(page.getByText('AI insights prompt', { exact: true })).toHaveCount(0);
    await expect(page).not.toHaveURL(/\/admin$/);
  });
});

test.describe('Org admin AI insight wording (layered on the site wording)', () => {
  test.describe.configure({ mode: 'serial' });

  const ORG_TONE = 'Short, upbeat and plain. No jargon.';
  const settingsUrl = () => `/organizations/${world.org.id}/settings/admin`;

  test.beforeAll(async () => {
    const sql = connect();
    try {
      await sql`UPDATE organizations SET ai_enabled = true, ai_enabled_by_site_admin = true WHERE id = ${world.org.id}`;
    } finally {
      await sql.end();
    }
  });

  test('org admin sets a tone, reloads and sees it; the other slots show the inherited text', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await page.goto(settingsUrl());
    await expect(page.getByText('Insight wording')).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('textbox', { name: 'Athlete tone' })).toHaveAttribute('placeholder', /\S{10}/, { timeout: 20000 });
    // Role and checklist are site-only
    await expect(page.getByRole('textbox', { name: 'Role' })).toHaveCount(0);

    await page.getByRole('textbox', { name: 'Parent tone' }).fill(ORG_TONE);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Settings updated').first()).toBeVisible({ timeout: 10000 });

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Parent tone' })).toHaveValue(ORG_TONE, { timeout: 20000 });
    await expect(page.getByRole('textbox', { name: 'Coach tone' })).toHaveValue('');
  });

  test('a coach cannot write the wording or read the inherited text', async ({ page }) => {
    await world.signIn(page, 'coach');
    const patch = await page.request.patch(`/api/organizations/${world.org.id}/org-settings`, { data: { aiPromptOverrides: { toneCoach: 'x' } } });
    expect(patch.status()).toBe(403);
    expect((await page.request.get(`/api/organizations/${world.org.id}/ai-prompt-defaults`)).status()).toBe(403);
    const org = await (await page.request.get(`/api/organizations/${world.org.id}`)).json();
    expect(org).not.toHaveProperty('aiPromptOverrides');
  });
});
