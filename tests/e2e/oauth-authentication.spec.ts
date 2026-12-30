import { test, expect } from '@playwright/test';

/**
 * The login page around Google / Apple sign-in: the provider buttons and the messages the server
 * redirects back with. The provider status is stubbed, so no OAuth credentials are needed; the
 * server side (state check, return path, deactivated accounts) is in packages/api/routes/__tests__.
 */

// A service worker would answer requests before page.route sees them
test.use({ storageState: { cookies: [], origins: [] }, serviceWorkers: 'block' });

test.describe('OAuth on the login page', () => {
  for (const provider of ['Google', 'Apple']) {
    test(`the ${provider} button starts the sign-in and keeps the return path`, async ({ page }) => {
      const path = `/api/auth/${provider.toLowerCase()}`;
      await page.route('**/api/auth/oauth-status', route => route.fulfill({ json: { googleEnabled: true, appleEnabled: true } }));
      await page.route(url => url.pathname === path, route => route.fulfill({ body: 'provider' }));

      await page.goto('/login?redirect=/my-sessions');
      await expect(page.getByText('Or continue with')).toBeVisible();
      await Promise.all([
        page.waitForURL(url => url.pathname === path && url.searchParams.get('redirect') === '/my-sessions'),
        page.getByRole('button', { name: `Continue with ${provider}` }).click(),
      ]);
    });
  }

  test('no provider buttons when none is configured', async ({ page }) => {
    await page.route('**/api/auth/oauth-status', route => route.fulfill({ json: { googleEnabled: false, appleEnabled: false } }));
    const status = page.waitForResponse('**/api/auth/oauth-status');
    await page.goto('/login');
    await status;
    await expect(page.getByTestId('button-login')).toBeVisible();
    await expect(page.getByRole('button', { name: /Continue with/ })).toHaveCount(0);
  });

  const MESSAGES = {
    'error=oauth_failed': 'OAuth authentication failed. Please try again.',
    'error=user_not_found': 'User account not found. Please contact support.',
    'error=linking_failed': 'Account linking failed. Please try again.',
    'error=account_deactivated': 'This account has been deactivated. Please contact your administrator.',
    'message=account_linked': 'Your account has been successfully linked!',
    'message=linking_email_sent': 'Please check your email to confirm account linking.',
  };

  for (const [query, text] of Object.entries(MESSAGES)) {
    test(`shows the message for ${query} and cleans the address`, async ({ page }) => {
      await page.goto(`/login?${query}`);
      await expect(page.getByText(text)).toBeVisible();
      await expect(page).toHaveURL(/\/login$/);
    });
  }
});
