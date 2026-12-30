import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { createWorld, type World } from './helpers/world';

/**
 * The "Derived Metrics Recalculation" card on an organization's metrics page, and who may trigger it.
 * Each recalculation runs on an organization of this spec's own (the route allows 5 per hour).
 */

test.use({ storageState: { cookies: [], origins: [] } });

let world: World;
let other: World;

test.beforeAll(async () => {
  world = await createWorld('Recalc', { athletes: 1 });
  other = await createWorld('Recalc Other', { athletes: 1, measurements: false });
});

test.afterAll(async () => {
  if (world) await world.remove();
  if (other) await other.remove();
});

const CARD = 'Derived Metrics Recalculation';
// Only the confirmation dialog asks this; the card's own text is similar
const CONFIRM = 'Are you sure you want to continue?';

async function recalculate(page: Page) {
  await page.getByRole('button', { name: 'Recalculate', exact: false }).click();
  const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await expect(dialog.getByText(CONFIRM)).toBeVisible();
  await dialog.getByRole('button', { name: 'Recalculate' }).click();
  await expect(page.getByText('Derived Metrics Recalculated', { exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();
}

test.describe('Derived metrics recalculation', () => {
  test('org admin can cancel, then recalculate their own organization only', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await page.goto(`/organizations/${world.org.id}/metrics`);
    await expect(page.getByText(CARD)).toBeVisible();

    let posted = false;
    page.on('request', r => { if (r.url().includes('recalculate-derived-metrics')) posted = true; });
    await page.getByRole('button', { name: 'Recalculate' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText(CONFIRM)).toHaveCount(0);
    expect(posted).toBe(false);

    await recalculate(page);

    const refused = await page.request.post(`/api/organizations/${other.org.id}/recalculate-derived-metrics`);
    expect(refused.status()).toBe(403);
  });

  test('a coach has no card and is refused by the API', async ({ page }) => {
    await world.signIn(page, 'coach');
    const url = `/organizations/${world.org.id}/metrics`;
    await page.goto(url);
    // Coaches get the read-only metrics table
    await expect(page.getByRole('heading', { name: 'Metrics Configuration' }).first()).toBeVisible();
    await expect(page.getByText('10-Yard Fly, 10 yd run-in')).toBeVisible();
    await expect(page.getByText(CARD)).toHaveCount(0);
    const refused = await page.request.post(`/api/organizations/${world.org.id}/recalculate-derived-metrics`);
    expect(refused.status()).toBe(403);
  });

  test('site admin can recalculate any organization', async ({ page }) => {
    await loginAsDefaultUser(page);
    await page.request.put('/api/profile/onboarding-status', { data: { completed: true } });
    await page.goto(`/organizations/${other.org.id}/metrics`);
    await expect(page.getByText(CARD)).toBeVisible();
    await recalculate(page);
  });
});
