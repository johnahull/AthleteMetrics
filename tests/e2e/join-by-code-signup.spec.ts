import { test, expect, type Page } from '@playwright/test';

/**
 * E2E: signing up from a /join/:code link requests membership in that organization.
 *
 * API calls are stubbed with page.route, so no user or membership is created in the target
 * environment and no real join code is needed.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';

async function fillAndSubmitRegistration(page: Page) {
  await expect(page).toHaveURL(/\/register\?redirect=\/join\/JOINBTA/);
  await page.getByLabel('First Name').fill('Lucy');
  await page.getByLabel('Last Name').fill('Ortiz');
  await page.getByLabel('Date of Birth').fill('1990-01-01');
  await page.getByLabel('Email').fill('lucy@example.com');
  await page.getByLabel('Username').fill('lucyortiz');
  await page.getByLabel('Password', { exact: true }).fill('Str0ng!Passw0rd');
  await page.getByLabel('Confirm Password').fill('Str0ng!Passw0rd');
  await page.getByTestId('checkbox-terms-accepted').click();
  const submit = page.getByRole('button', { name: /create account/i });
  await expect(submit).toBeEnabled(); // enabled once the debounced username/email checks pass
  await submit.click();
}

// A service worker would answer requests before page.route sees them
test.use({ serviceWorkers: 'block', storageState: { cookies: [], origins: [] } });

test.describe('Join link signup', () => {
  // Signed out, whatever the target environment (or none) says
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/me', (route) => route.fulfill({ status: 401, json: {} }));
  });

  test('register from /join/:code requests membership and shows the result', async ({ page }) => {
    let registerBody: Record<string, unknown> = {};

    await page.route('**/api/organizations/join/JOINBTA', (route) =>
      route.fulfill({ json: { organization: { id: 'org-1', name: 'Big Time Athletes', description: null, location: null, orgType: 'club', autoApproveRequests: true } } }),
    );
    await page.route('**/api/auth/check-**', (route) => route.fulfill({ json: { available: true } }));
    await page.route('**/api/auth/register', (route) => {
      registerBody = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: { success: true, join: { status: 'approved', organizationName: 'Big Time Athletes' } } });
    });

    await page.goto(`${BASE_URL}/join/JOINBTA`);
    await page.getByRole('button', { name: /create account/i }).click();
    await fillAndSubmitRegistration(page);

    await expect(page.getByText("You've joined Big Time Athletes.")).toBeVisible();
    expect(registerBody.joinCode).toBe('JOINBTA');
  });

  test('an unverified signup to an auto-approve org is told it will join once the email is verified', async ({ page }) => {
    await page.route('**/api/organizations/join/JOINBTA', (route) =>
      route.fulfill({ json: { organization: { id: 'org-1', name: 'Big Time Athletes', description: null, location: null, orgType: 'club', autoApproveRequests: true } } }),
    );
    await page.route('**/api/auth/check-**', (route) => route.fulfill({ json: { available: true } }));
    await page.route('**/api/auth/register', (route) =>
      route.fulfill({
        status: 201,
        json: { success: true, join: { status: 'pending', organizationName: 'Big Time Athletes', awaitingEmailVerification: true } },
      }),
    );

    await page.goto(`${BASE_URL}/join/JOINBTA`);
    await page.getByRole('button', { name: /create account/i }).click();
    await fillAndSubmitRegistration(page);

    await expect(
      page.getByText("Verify your email and you'll be added to Big Time Athletes automatically."),
    ).toBeVisible();
  });

  test('join link survives the detour through login to "Sign up"', async ({ page }) => {
    await page.goto(`${BASE_URL}/login?redirect=/join/JOINBTA`);
    await page.getByRole('link', { name: 'Sign up' }).click();
    await expect(page).toHaveURL(/\/register\?redirect=\/join\/JOINBTA/);
  });

  test('a first Google sign-in keeps the join link through profile completion', async ({ page }) => {
    let profileBody: Record<string, unknown> = {};
    await page.route('**/api/organizations/join/JOINBTA', (route) =>
      route.fulfill({ json: { organization: { id: 'org-1', name: 'Big Time Athletes', description: null, location: null, orgType: 'club', autoApproveRequests: true } } }),
    );
    await page.route('**/api/profile/complete', (route) => {
      profileBody = route.request().postDataJSON();
      return route.fulfill({
        json: {
          success: true,
          requiresParentalConsent: true,
          join: { status: 'pending', organizationName: 'Big Time Athletes', awaitingParentalConsent: true },
        },
      });
    });

    await page.goto(`${BASE_URL}/join/JOINBTA`);
    await expect(page.getByText('Join Big Time Athletes')).toBeVisible();

    // Google returns the new user, who has no date of birth, to /my-dashboard
    await page.route('**/api/auth/me', (route) =>
      route.fulfill({ json: { user: { id: 'u1', firstName: 'Lucy', lastName: 'Ortiz', role: 'athlete', missingProfileFields: ['birthDate'] } } }),
    );
    await page.route('**/api/auth/me/organizations', (route) => route.fulfill({ json: [] }));
    await page.goto(`${BASE_URL}/my-dashboard`);
    await expect(page).toHaveURL(/\/complete-profile/);

    await page.getByLabel('Date of Birth').fill(`${new Date().getFullYear() - 10}-01-01`);
    await page.getByLabel(/parent or guardian email/i).fill('parent@example.com');
    await expect(page.getByText(/you are joining big time athletes/i)).toBeVisible();
    await page.getByRole('button', { name: 'Continue' }).click();

    await expect(page.getByText(/your request to join big time athletes is saved/i)).toBeVisible();
    expect(profileBody.joinCode).toBe('JOINBTA');
  });

  test('login honors a safe ?redirect and ignores an unsafe one', async ({ page }) => {
    await page.route('**/api/auth/login', (route) =>
      route.fulfill({ json: { user: { id: 'u1' }, redirectUrl: '/dashboard' } }),
    );
    await page.route('**/api/organizations/join/JOINBTA', (route) =>
      route.fulfill({ status: 404, json: { message: 'Organization not found' } }),
    );

    await page.goto(`${BASE_URL}/login?redirect=/join/JOINBTA`);
    await page.getByTestId('input-username').fill('lucy');
    await page.getByTestId('input-password').fill('pw');
    await Promise.all([
      page.waitForURL((u) => u.pathname === '/join/JOINBTA'),
      page.getByTestId('button-login').click(),
    ]);

    for (const unsafe of ['//evil.com', '/.//evil.com']) {
      await page.goto(`${BASE_URL}/login?redirect=${encodeURIComponent(unsafe)}`);
      await page.getByTestId('input-username').fill('lucy');
      await page.getByTestId('input-password').fill('pw');
      // falls back to the backend redirectUrl, on this origin
      await Promise.all([
        page.waitForURL((u) => u.pathname === '/dashboard' && u.host === new URL(BASE_URL).host),
        page.getByTestId('button-login').click(),
      ]);
    }
  });
});
