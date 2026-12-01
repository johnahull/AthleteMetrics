import { test, expect, Page } from '@playwright/test';
import { loginAsAthlete, loginAsDefaultUser } from './helpers/auth';

/**
 * SPRINT FORM REVIEWS E2E Tests (AM-FEAT-028)
 *
 * - A coach / admin adds a review on the athlete profile (YouTube link, release checkbox required), edits it and deletes it
 * - The athlete sees the review on /my-dashboard, read-only: no Add button, no edit or delete
 *
 * The athlete half needs a real athlete login that is a member of an organization the admin can write in
 * (E2E_ATHLETE_USERNAME / E2E_ATHLETE_PASSWORD); it skips itself otherwise. Run locally until the E2E suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const card = (page: Page) => page.getByTestId('form-reviews-card');
const dialog = (page: Page) => page.getByTestId('form-review-dialog');
const VIDEO = 'https://youtu.be/dQw4w9WgXcQ';

async function getOrganization(page: Page): Promise<{ id: string; name: string }> {
  const list = await page.request.get(`${BASE_URL}/api/organizations`);
  expect(list.ok()).toBeTruthy();
  const existing = (await list.json()) as Array<{ id: string; name: string; isActive?: boolean }>;
  const usable = existing.find((o) => o.isActive !== false);
  if (usable) return usable;
  const created = await page.request.post(`${BASE_URL}/api/organizations`, { data: { name: `ReviewsOrg_${Date.now().toString(36)}` } });
  expect(created.ok()).toBeTruthy();
  return created.json();
}

async function createAthlete(page: Page) {
  const org = await getOrganization(page);
  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const response = await page.request.post(`${BASE_URL}/api/athletes`, {
    data: { firstName: 'Reviewed', lastName: `Athlete${tag}`, birthYear: 2008, sports: ['Track'], status: 'active', organizationId: org.id },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

/** Adds a review through the dialog and returns its id (for cleanup) */
async function addReview(page: Page, title: string): Promise<string> {
  await page.getByTestId('add-form-review-button').click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByLabel('YouTube link').fill(VIDEO);
  await expect(dialog(page).getByTestId('video-preview')).toBeVisible();
  await dialog(page).getByLabel('Title').fill(title);
  await dialog(page).getByLabel('Focus cue').fill('Push the floor away');
  await dialog(page).getByTestId('save-form-review').click();
  // The release checkbox is required
  await expect(dialog(page).getByText(/confirm you have a parent media release/i)).toBeVisible();
  await dialog(page).getByRole('checkbox', { name: /parent media release/i }).click();
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/form-reviews$/.test(r.url()) && r.ok());
  await dialog(page).getByTestId('save-form-review').click();
  const { review } = await (await created).json();
  await expect(dialog(page)).toBeHidden();
  return review.id;
}

test.describe('Sprint form reviews', () => {
  test('coach adds, edits and deletes a form review on the athlete profile', async ({ page }) => {
    await loginAsDefaultUser(page);
    const athlete = await createAthlete(page);
    let reviewId: string | undefined;
    try {
      await page.goto(`${BASE_URL}/athletes/${athlete.id}`);
      await expect(card(page)).toBeVisible();
      await expect(page.getByTestId('no-form-reviews')).toBeVisible();

      reviewId = await addReview(page, '30m acceleration, rep 3');
      const rows = card(page).getByTestId('form-review');
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText('30m acceleration, rep 3');
      await expect(rows.first().getByRole('link', { name: 'Watch on YouTube' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

      // The same video cannot be added twice
      await page.getByTestId('add-form-review-button').click();
      await dialog(page).getByLabel('YouTube link').fill(VIDEO);
      await dialog(page).getByLabel('Title').fill('Again');
      await dialog(page).getByRole('checkbox', { name: /parent media release/i }).click();
      await dialog(page).getByTestId('save-form-review').click();
      await expect(page.getByText('This video is already added for this athlete.')).toBeVisible();
      await dialog(page).getByRole('button', { name: 'Cancel' }).click();

      await rows.first().getByRole('button', { name: 'Edit form review' }).click();
      await dialog(page).getByLabel('Title').fill('30m acceleration, rep 4');
      await dialog(page).getByTestId('save-form-review').click();
      await expect(dialog(page)).toBeHidden();
      await expect(card(page)).toContainText('30m acceleration, rep 4');

      await rows.first().getByRole('button', { name: 'Delete form review' }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(page.getByTestId('no-form-reviews')).toBeVisible();
    } finally {
      // Delete only what this test created: its review, then its athlete
      if (reviewId) await page.request.delete(`${BASE_URL}/api/athlete-form-reviews/${reviewId}`);
      await page.request.delete(`${BASE_URL}/api/athletes/${athlete.id}`);
    }
  });

  test('the athlete sees the review read-only on the dashboard', async ({ browser }) => {
    test.skip(!process.env.E2E_ATHLETE_USERNAME, 'needs E2E_ATHLETE_USERNAME / E2E_ATHLETE_PASSWORD');

    const athletePage = await (await browser.newContext()).newPage();
    await loginAsAthlete(athletePage);
    const me = await (await athletePage.request.get(`${BASE_URL}/api/auth/me`)).json();
    const athleteId = me.user?.athleteId ?? me.user?.id;

    const adminPage = await (await browser.newContext()).newPage();
    await loginAsDefaultUser(adminPage);
    await adminPage.goto(`${BASE_URL}/athletes/${athleteId}`);
    await expect(card(adminPage)).toBeVisible();
    const reviewId = await addReview(adminPage, `Athlete-visible ${Date.now().toString(36)}`);
    try {
      await athletePage.goto(`${BASE_URL}/my-dashboard`);
      await expect(card(athletePage)).toBeVisible();
      await expect(card(athletePage).getByTestId('form-review').first()).toContainText('Athlete-visible');
      await expect(card(athletePage).getByTestId('add-form-review-button')).toHaveCount(0);
      await expect(card(athletePage).getByRole('button', { name: 'Edit form review' })).toHaveCount(0);
      await expect(card(athletePage).getByRole('button', { name: 'Delete form review' })).toHaveCount(0);
    } finally {
      // Delete only the review this test added
      await adminPage.request.delete(`${BASE_URL}/api/athlete-form-reviews/${reviewId}`);
    }
  });
});
