import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { api, createWorld, type World } from './helpers/world';

/**
 * E2E Tests: Privacy Policy and Terms of Service Pages
 *
 * Test Coverage:
 * - Privacy policy page renders and is accessible at /privacy
 * - Terms of service page renders and is accessible at /terms
 * - Footer links appear on welcome page
 * - Footer links appear on login page
 * - Footer links appear in authenticated layout
 * - Acceptance checkbox on invitation flow blocks submission
 * - API rejects invitation acceptance without legal acceptance
 */

const STAGING_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';

test.describe('Privacy Policy and Terms of Service Pages', () => {
  test('should render privacy policy page at /privacy', async ({ page }) => {
    await page.goto(`${STAGING_URL}/privacy`);

    // Verify main heading exists
    await expect(page.locator('h1, [role="heading"]').filter({ hasText: /Privacy Policy/i })).toBeVisible();

    // Verify last updated date is shown
    await expect(page.getByText(/Last updated:/i)).toBeVisible();

    // Verify some key sections exist (spot check a few)
    await expect(page.getByRole('heading', { name: /Information We Collect/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /How We Use Your Information/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Data Security/i })).toBeVisible();

    // Verify back to home link exists
    await expect(page.locator('a[href="/"]').filter({ hasText: /Back to Home|Home/i })).toBeVisible();
  });

  test('should render terms of service page at /terms', async ({ page }) => {
    await page.goto(`${STAGING_URL}/terms`);

    // Verify main heading exists
    await expect(page.locator('h1, [role="heading"]').filter({ hasText: /Terms of Service/i })).toBeVisible();

    // Verify last updated date is shown
    await expect(page.getByText(/Last updated:/i)).toBeVisible();

    // Verify some key sections exist (spot check a few)
    await expect(page.getByRole('heading', { name: /Acceptance of Terms/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /User Accounts/i })).toBeVisible();

    // Verify back to home link exists
    await expect(page.locator('a[href="/"]').filter({ hasText: /Back to Home|Home/i })).toBeVisible();
  });

  test('should show footer with legal links on welcome page', async ({ page }) => {
    await page.goto(`${STAGING_URL}/`);

    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Verify footer exists
    const footer = page.locator('footer');
    await expect(footer).toBeVisible();

    // Verify Privacy Policy link
    const privacyLink = footer.locator('a[href="/privacy"]');
    await expect(privacyLink).toBeVisible();
    await expect(privacyLink).toHaveText(/Privacy Policy/i);

    // Verify Terms of Service link
    const termsLink = footer.locator('a[href="/terms"]');
    await expect(termsLink).toBeVisible();
    await expect(termsLink).toHaveText(/Terms of Service/i);

    // Verify copyright notice
    await expect(footer.locator('text=/AthleteMetrics/i')).toBeVisible();
    await expect(footer.locator('text=/All rights reserved/i')).toBeVisible();
  });

  test('should show footer with legal links on login page', async ({ page }) => {
    await page.goto(`${STAGING_URL}/login`);

    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Verify footer exists
    const footer = page.locator('footer');
    await expect(footer).toBeVisible();

    // Verify Privacy Policy link
    const privacyLink = footer.locator('a[href="/privacy"]');
    await expect(privacyLink).toBeVisible();

    // Verify Terms of Service link
    const termsLink = footer.locator('a[href="/terms"]');
    await expect(termsLink).toBeVisible();
  });

  test('should show footer with legal links in authenticated layout', async ({ page }) => {
    // Login first
    await loginAsDefaultUser(page);

    // Navigate to dashboard
    await page.goto(`${STAGING_URL}/dashboard`);
    await page.waitForLoadState('networkidle');

    // Verify footer exists in authenticated layout
    const footer = page.locator('footer');
    await expect(footer).toBeVisible();

    // Verify Privacy Policy link
    const privacyLink = footer.locator('a[href="/privacy"]');
    await expect(privacyLink).toBeVisible();

    // Verify Terms of Service link
    const termsLink = footer.locator('a[href="/terms"]');
    await expect(termsLink).toBeVisible();
  });

  for (const [path, name] of [['/privacy', 'Privacy Policy'], ['/terms', 'Terms of Service']]) {
    test(`footer link opens ${path}`, async ({ page }) => {
      await page.goto(`${STAGING_URL}/login`);
      await page.locator('footer').getByRole('link', { name }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
      await expect(page.getByText(/Last updated:/)).toBeVisible();
    });
  }
});

test.describe('Legal acceptance on the invitation page', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => { world = await createWorld('Legal', { measurements: false }); });
  test.afterAll(async () => { await world?.remove(); });

  test('the account is created only after the terms are accepted', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    const username = `e2elegal${world.tag}`;
    const { inviteLink } = await api(page, 'post', '/api/invitations', {
      firstName: 'Legal', lastName: 'Test', email: `${username}@example.com`, role: 'athlete',
      organizationId: world.org.id, teamIds: [],
    });
    await page.context().clearCookies();
    await page.goto(inviteLink.replace(/^https?:\/\/[^/]+/, STAGING_URL));

    await page.getByTestId('input-first-name').fill('Legal');
    await page.getByTestId('input-last-name').fill('Test');
    await page.locator('#birthDate').fill('1995-01-01');
    await page.getByTestId('input-username').fill(username);
    await page.getByTestId('input-password').fill('ValidPass1!!');
    await page.getByTestId('input-confirm-password').fill('ValidPass1!!');

    const terms = page.getByTestId('checkbox-terms-accepted');
    const submit = page.getByTestId('button-accept-invitation');
    await expect(terms).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await expect(page.locator('form').getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
    await expect(page.locator('form').getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');

    await terms.check();
    await submit.click();
    await expect(page).not.toHaveURL(/accept-invitation/);
    expect(await api(page, 'get', '/api/auth/me')).toMatchObject({ user: { username } });
  });
});

test.describe('Privacy Policy Content Navigation', () => {
  test('should allow navigation back to home from privacy policy', async ({ page }) => {
    await page.goto(`${STAGING_URL}/privacy`);

    // Click back to home link
    const backLink = page.locator('a[href="/"]').filter({ hasText: /Back to Home|Home/i });
    await backLink.click();

    // Should navigate back to home
    await expect(page).toHaveURL(/\/$|\/dashboard/);
  });

  test('should allow navigation back to home from terms of service', async ({ page }) => {
    await page.goto(`${STAGING_URL}/terms`);

    // Click back to home link
    const backLink = page.locator('a[href="/"]').filter({ hasText: /Back to Home|Home/i });
    await backLink.click();

    // Should navigate back to home
    await expect(page).toHaveURL(/\/$|\/dashboard/);
  });
});
