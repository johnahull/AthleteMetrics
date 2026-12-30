import { test, expect } from '@playwright/test';
import { createWorld, api, type World } from './helpers/world';
import { connect } from './helpers/organization';

/**
 * The template library: system templates, search, preview and cloning into the organization.
 * CI seeds no system templates, so the spec adds one of its own.
 * Keep it small: all wellness reads of the whole suite share one rate limit per IP.
 */

let world: World;
let templateId: string;
let name: string;

test.beforeAll(async () => {
  world = await createWorld('Wellness Library', { athletes: 1, measurements: false });
  name = `Library Template ${world.tag}`;
  const sql = connect();
  try {
    const config = { questions: [{ id: 'sleep', type: 'boolean', label: `Slept well ${world.tag}?`, required: true }] };
    const [row] = await sql<Array<{ id: string }>>`
      INSERT INTO wellness_templates (name, description, config, category, tags, is_system_seeded)
      VALUES (${name}, 'E2E system template', ${sql.json(config)}, 'recovery', ${[`tag-${world.tag}`]}, true)
      RETURNING id`;
    templateId = row.id;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    await sql`DELETE FROM wellness_templates WHERE id = ${templateId}`;
  } finally {
    await sql.end();
  }
  await world?.remove();
});

test('a coach searches the library, previews a template and clones it', async ({ page }) => {
  await world.signIn(page, 'coach');
  await api(page, 'put', '/api/profile/onboarding-status', { completed: true });
  await page.goto('/wellness');
  await page.getByRole('tab', { name: 'Library', exact: true }).click();

  const card = page.getByTestId(`template-card-${templateId}`);
  await expect(card).toContainText(name);
  await page.getByRole('tab', { name: /^Injury/ }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('tab', { name: /^Recovery/ }).click();
  await expect(card).toBeVisible();

  const search = page.getByTestId('input-search-templates');
  await search.fill('zzzz-no-such-template');
  await expect(page.getByText(/No templates match your filters/)).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).last().click();
  await expect(search).toHaveValue('');
  await expect(card).toBeVisible();

  await page.getByTestId(`button-preview-${templateId}`).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`Slept well ${world.tag}?`);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The card's Clone button opens the preview, which does the cloning
  await page.getByTestId(`button-clone-${templateId}`).click();
  const [cloned] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/clone')),
    dialog.getByRole('button', { name: 'Clone to My Organization' }).click(),
  ]);
  expect(cloned.ok()).toBeTruthy();
  await page.getByRole('tab', { name: 'Templates', exact: true }).click();
  await expect(page.getByText(name).first()).toBeVisible();
});
