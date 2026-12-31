import { test, expect, type Browser, type Page } from '@playwright/test';
import postgres from 'postgres';
import { loginAsDefaultUser, loginWithCredentials, logout } from './helpers/auth';
import { createOwnOrganization, deactivateOrganization } from './helpers/organization';

/**
 * Role permissions, with one real account per role in an organization of its own. The E2E_*_USERNAME accounts are not
 * used: in CI they are all the same site admin, so nothing about roles could be checked with them.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const PASSWORD = 'RolePass-4821!';
const XSS = '<img src=x onerror="window.__xss=1">';

type Role = 'org_admin' | 'coach' | 'athlete';
let orgA: { id: string; name: string };
let orgB: { id: string; name: string };
let athleteA: { id: string };
let athleteB: { id: string };
let tag: string;
const username = (role: Role) => `e2e_perm_${role}_${tag}`;

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'serial' });

async function setUp(browser: Browser) {
  tag = Date.now().toString(36);
  orgA = await createOwnOrganization(`Permissions A ${tag}`);
  orgB = await createOwnOrganization(`Permissions B ${tag}`);
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await loginAsDefaultUser(page);
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${BASE_URL}${path}`, { data });
    expect(response.ok(), `${path}: ${await response.text()}`).toBeTruthy();
    return response.json();
  };
  for (const role of ['org_admin', 'coach', 'athlete'] as const) {
    await post(`/api/organizations/${orgA.id}/users`, {
      username: username(role), password: PASSWORD, firstName: 'Perm', lastName: `Login${tag}`, emails: [`${username(role)}@example.com`], role,
    });
  }
  athleteA = await post('/api/athletes', { firstName: XSS, lastName: `InA${tag}`, birthDate: '1995-04-01', organizationId: orgA.id });
  athleteB = await post('/api/athletes', { firstName: 'Perm', lastName: `InB${tag}`, birthDate: '1995-04-01', organizationId: orgB.id });
  await context.close();

  // The profile gate stops an athlete without a birth date
  const url = process.env.DATABASE_URL!;
  const sql = postgres(url, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : 'require' });
  await sql`UPDATE users SET birth_date = '1995-01-01' WHERE username = ${username('athlete')}`;
  // The first-visit tour opens a moment after sign-in and covers the sign-out button
  await sql`UPDATE users SET has_completed_onboarding = true WHERE username IN ${sql((['org_admin', 'coach', 'athlete'] as const).map(username))}`;
  await sql.end();
}

const signIn = (page: Page, role: Role) => loginWithCredentials(page, username(role), PASSWORD);
const status = async (page: Page, path: string) => (await page.request.get(`${BASE_URL}${path}`)).status();

test.describe('Role permissions', () => {
  test.beforeAll(({ browser }) => setUp(browser));
  test.afterAll(async () => {
    for (const org of [orgA, orgB]) if (org) await deactivateOrganization(org.id);
  });

  test('an athlete reaches neither other athletes nor staff pages', async ({ page }) => {
    await signIn(page, 'athlete');
    expect([403, 404]).toContain(await status(page, `/api/athletes/${athleteA.id}`));
    expect([403, 404]).toContain(await status(page, `/api/athletes/${athleteB.id}`));

    await expect(page.getByTestId('nav-notification-settings')).toBeVisible();
    await expect(page.getByTestId('nav-user-management')).toHaveCount(0);
    for (const path of ['/athletes', '/admin', '/user-management']) {
      await page.goto(`${BASE_URL}${path}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByText(`InA${tag}`)).toHaveCount(0);
      await expect(page.getByTestId('button-add-athlete')).toHaveCount(0);
      await expect(page.getByTestId('send-invitation-button')).toHaveCount(0);
      await expect(page.getByText('Derived Metrics Recalculation')).toHaveCount(0);
    }
  });

  test('a coach sees only the athletes of their own organization', async ({ page }) => {
    await signIn(page, 'coach');
    await page.goto(`${BASE_URL}/athletes`);
    await expect(page.getByText(`InA${tag}`).first()).toBeVisible();
    await expect(page.getByText(`InB${tag}`)).toHaveCount(0);

    expect(await status(page, `/api/athletes/${athleteA.id}`)).toBe(200);
    expect([403, 404]).toContain(await status(page, `/api/athletes/${athleteB.id}`));
    expect(await status(page, `/api/organizations/${orgB.id}/profile`)).toBe(403);
  });

  test('a coach opens their organization page but does not administer', async ({ page }) => {
    await signIn(page, 'coach');
    await page.goto(`${BASE_URL}/organizations/${orgA.id}`);
    await expect(page.getByText('Organization Profile')).toBeVisible();
    await expect(page.getByTestId('button-manage-users')).toHaveCount(0);

    await page.goto(`${BASE_URL}/admin`);
    await page.waitForURL((url) => url.pathname !== '/admin');
    expect(await status(page, '/api/users/unaffiliated')).toBe(403);
  });

  test('an org admin manages the users of their own organization only', async ({ page }) => {
    await signIn(page, 'org_admin');
    await page.goto(`${BASE_URL}/organizations/${orgA.id}`);
    await expect(page.getByTestId('button-manage-users')).toBeVisible();

    // Organization settings are for site admins
    await page.goto(`${BASE_URL}/organizations/${orgA.id}/settings`);
    await expect(page.getByText('Access Denied')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save Changes' })).toHaveCount(0);

    await page.getByTestId('nav-user-management').click();
    await expect(page.getByTestId('send-invitation-button')).toBeVisible();
    await expect(page.getByTestId('add-site-admin-button')).toHaveCount(0);

    const added = await page.request.post(`${BASE_URL}/api/organizations/${orgB.id}/users`, {
      data: { username: `refused_${tag}`, password: PASSWORD, firstName: 'No', lastName: 'Entry', emails: [`refused_${tag}@example.com`], role: 'coach' },
    });
    expect(added.status()).toBe(403);
  });

  test('a site admin sees every organization', async ({ page }) => {
    await loginAsDefaultUser(page);
    await page.goto(`${BASE_URL}/organizations`);
    await expect(page.getByText(orgA.name)).toBeVisible();
    await expect(page.getByText(orgB.name)).toBeVisible();
  });

  test('a name with markup is shown as text', async ({ page }) => {
    await signIn(page, 'coach');
    await page.goto(`${BASE_URL}/athletes/${athleteA.id}`);
    // The server drops the event handler; what is left is shown as text, not as an image
    await expect(page.getByRole('heading', { name: /<img src="?x"?>/ }).first()).toBeVisible();
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test('an athlete id that is not an id finds nothing', async ({ page }) => {
    await signIn(page, 'coach');
    await page.goto(`${BASE_URL}/athletes/${encodeURIComponent("1' OR '1'='1")}`);
    await expect(page.getByText('Athlete Not Found')).toBeVisible();
  });

  test('without a session the API answers 401 and pages go to sign-in', async ({ page }) => {
    // Not /api/teams or /api/organizations: the whole suite can use up their limit for each IP, which answers 429 first
    for (const path of ['/api/athletes', '/api/measurements', '/api/users/unaffiliated']) {
      expect(await status(page, path), path).toBe(401);
    }
    await page.goto(`${BASE_URL}/athletes`);
    await expect(page).toHaveURL(/\/login/);
  });

  test('a session cookie does not work after sign-out', async ({ page, context }) => {
    await signIn(page, 'coach');
    const cookies = await context.cookies();
    expect(await status(page, '/api/auth/me')).toBe(200);
    await logout(page);
    await context.clearCookies();
    await context.addCookies(cookies);
    expect(await status(page, '/api/auth/me')).toBe(401);
  });
});
