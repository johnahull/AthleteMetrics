/**
 * Manage eval templates (AM-FEAT-019): the list behind Events "Manage templates", editing an organization template
 * (and the New event picker showing it), deleting one, and the default template being read-only for a coach.
 */

import { test, expect } from '@playwright/test';
import { connect } from './helpers/organization';
import { api, createWorld, type World } from './helpers/world';

test.describe('Manage eval templates', () => {
  test.describe.configure({ mode: 'serial' });

  let world: World;
  let templateName = '';
  let renamed = '';
  let toDelete = '';
  let defaultName = '';
  const created = { templateId: '', deleteId: '', defaultId: '' };

  test.beforeAll(async ({ browser }) => {
    world = await createWorld('Eval templates', { measurements: false });
    templateName = `Manage ${world.tag}`;
    renamed = `Managed ${world.tag}`;
    toDelete = `Delete me ${world.tag}`;
    defaultName = `Default ${world.tag}`;
    // A default template (no organization) of this spec's own: CI has none
    const sql = connect();
    try {
      [{ id: created.defaultId }] = await sql<Array<{ id: string }>>`
        INSERT INTO eval_battery_templates (name, sport, metrics)
        VALUES (${defaultName}, 'SOCCER', ${sql.json([{ metricKey: 'FLY_10', isRequired: true, displayOrder: 0 }])}) RETURNING id`;
    } finally {
      await sql.end();
    }

    const sql2 = connect();
    try {
      await sql2`UPDATE organizations SET events_enabled = true WHERE id = ${world.org.id}`;
    } finally {
      await sql2.end();
    }

    const context = await browser.newContext();
    const page = await context.newPage();
    await world.signIn(page, 'coach');
    const make = async (name: string) =>
      (await api(page, 'post', `/api/organizations/${world.org.id}/eval-templates`, {
        name,
        sport: 'SOCCER',
        metrics: [
          { metricKey: 'DASH_40', isRequired: true, displayOrder: 0 },
          { metricKey: 'FLY_10', isRequired: false, displayOrder: 1 },
        ],
      })).id as string;
    created.templateId = await make(templateName);
    created.deleteId = await make(toDelete);
    await context.close();
  });

  test.afterAll(async () => {
    const sql = connect();
    try {
      await sql`DELETE FROM eval_battery_templates WHERE id = ${created.defaultId}`;
    } finally {
      await sql.end();
    }
    await world?.remove();
  });

  test.beforeEach(async ({ page }) => {
    await world.signIn(page, 'coach');
  });

  test('Events header links to the template list', async ({ page }) => {
    await page.goto(`/events`);
    await page.getByRole('link', { name: 'Manage templates' }).click();
    await expect(page).toHaveURL(/\/events\/templates$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Eval templates' })).toBeVisible();
    await expect(page.getByRole('heading', { name: templateName })).toBeVisible();
  });

  test('edits a template (rename, required, reorder) and the New event picker shows it', async ({ page }) => {
    await page.goto(`/events/templates`);
    await page.getByRole('link', { name: `Edit ${templateName}` }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Edit template' })).toBeVisible();

    await expect(page.getByLabel('Name')).toHaveValue(templateName);
    await page.getByLabel('Name').fill(renamed);
    const rows = page.locator('[data-metric-row]');
    await expect(rows).toHaveCount(2);
    await rows.nth(1).getByRole('switch', { name: 'Required' }).click();
    await rows.nth(1).getByRole('button', { name: /^Move .+ up$/ }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Template saved').first()).toBeVisible();

    const saved = await api(page, 'get', `/api/eval-templates/${created.templateId}`);
    expect(saved.name).toBe(renamed);
    expect(saved.metrics.map((m: { metricKey: string; isRequired: boolean }) => [m.metricKey, m.isRequired])).toEqual([
      ['FLY_10', true],
      ['DASH_40', true],
    ]);

    await page.goto(`/events/new`);
    await page.getByLabel(/event name/i).fill(`Unused ${world.tag}`);
    await page.getByLabel(/start date/i).fill(new Date().toISOString().split('T')[0]);
    await page.getByRole('button', { name: /next/i }).click();
    await page.getByRole('button', { name: /next/i }).click();
    await page.getByRole('combobox', { name: /start from template/i }).click();
    await expect(page.getByRole('option', { name: renamed })).toBeVisible();
  });

  test('deletes an organization template after confirming', async ({ page }) => {
    await page.goto(`/events/templates`);
    await page.getByRole('button', { name: `Delete ${toDelete}` }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Events already created from it keep their tests.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: toDelete })).toBeVisible();

    await page.getByRole('button', { name: `Delete ${toDelete}` }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('heading', { name: toDelete })).toHaveCount(0);
    expect((await page.request.get(`/api/eval-templates/${created.deleteId}`)).status()).toBe(404);
  });

  test('a coach sees the default read-only, cannot PATCH it, and duplicates it', async ({ page }) => {
    await page.goto('/events/templates');
    await expect(page.getByRole('heading', { name: defaultName })).toBeVisible();
    await expect(page.getByRole('link', { name: `Edit ${defaultName}` })).toHaveCount(0);
    expect((await page.request.patch(`/api/eval-templates/${created.defaultId}`, { data: { description: 'x' } })).status()).toBe(403);

    await page.getByRole('link', { name: `View ${defaultName}` }).click();
    await expect(page.getByText(/Only a site admin can change the default template/)).toBeVisible();
    await page.getByRole('button', { name: 'Duplicate as my template' }).click();
    await expect(page.getByText('Template duplicated').first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Edit template' })).toBeVisible();
    const copy = await api(page, 'get', `/api/eval-templates/${page.url().split('/').pop()}`);
    expect(copy).toMatchObject({ name: `${defaultName} (copy)`, organizationId: world.org.id });
  });
});
