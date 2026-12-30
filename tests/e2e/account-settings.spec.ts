import { test, expect, type Page } from '@playwright/test';
import { loginWithCredentials } from './helpers/auth';
import { createWorld, WORLD_PASSWORD, type World } from './helpers/world';

/** /profile: name changes, password change and the security card, on accounts of this spec's own. */

test.use({ storageState: { cookies: [], origins: [] } });

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Account Settings', { athletes: 1, measurements: false });
});

test.afterAll(async () => {
  if (world) await world.remove();
});

const openProfile = async (page: Page) => {
  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'Profile Settings' })).toBeVisible();
};

test.describe('Account settings', () => {
  test('shows the account and saves a new name', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await openProfile(page);

    await expect(page.getByTestId('input-profile-username')).toHaveValue(world.users.athlete.username);
    await expect(page.getByTestId('input-profile-username')).toBeDisabled();
    await expect(page.getByTestId('input-profile-email')).toBeDisabled();
    await expect(page.getByText('Role: Athlete')).toBeVisible();
    await expect(page.getByText(/Email Status:\s*Not Verified/)).toBeVisible();

    const first = page.getByTestId('input-profile-firstName');
    const last = page.getByTestId('input-profile-lastName');
    await first.fill('');
    await last.fill('');
    await page.getByTestId('button-update-profile').click();
    await expect(page.getByText('First name is required')).toBeVisible();
    await expect(page.getByText('Last name is required')).toBeVisible();

    await first.fill('Renamed');
    await last.fill('Person');
    await page.getByTestId('button-update-profile').click();
    await expect(page.getByText('Profile updated successfully', { exact: true })).toBeVisible();
    await page.reload();
    await expect(first).toHaveValue('Renamed');
    await expect(last).toHaveValue('Person');
  });

  test('shows the role of each staff account', async ({ page }) => {
    for (const [role, label] of [['coach', 'Coach'], ['org_admin', 'Org Admin']] as const) {
      await world.signIn(page, role);
      await openProfile(page);
      await expect(page.getByText(`Role: ${label}`)).toBeVisible();
      await page.context().clearCookies();
    }
  });

  test('checks the new password and can be cancelled', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await openProfile(page);
    await page.getByTestId('button-change-password').click();

    const current = page.getByTestId('input-current-password');
    const next = page.getByTestId('input-new-password');
    const confirm = page.getByTestId('input-confirm-password');
    await current.fill('CurrentPass123!');
    for (const [password, message] of [
      ['Short1!', /at least 12 characters/i],
      ['passwordonly123!', /uppercase letter/i],
      ['PASSWORDONLY123!', /lowercase letter/i],
      ['PasswordOnlyAbc!', /at least one number/i],
      ['PasswordOnly1234', /special character/i],
    ] as const) {
      await next.fill(password);
      await confirm.fill(password);
      await page.getByTestId('button-save-password').click();
      await expect(page.getByText(message).first()).toBeVisible();
    }
    await next.fill('NewPassword456!');
    await confirm.fill('MismatchPass123!');
    await page.getByTestId('button-save-password').click();
    await expect(page.getByText(/Passwords don't match|Passwords must match/)).toBeVisible();

    await expect(current).toHaveAttribute('type', 'password');
    await current.locator('..').getByRole('button', { name: /password/i }).click();
    await expect(current).toHaveAttribute('type', 'text');

    await page.getByTestId('button-cancel-password').click();
    await expect(current).toHaveCount(0);
    await expect(page.getByTestId('button-change-password')).toBeVisible();
  });

  test('changes the password: the old one stops working', async ({ page }) => {
    const NEW = 'ChangedPass-5932!';
    const { username } = world.users.coach;
    await world.signIn(page, 'coach');
    await openProfile(page);
    await page.getByTestId('button-change-password').click();

    await page.getByTestId('input-current-password').fill('WrongPassword123!');
    await page.getByTestId('input-new-password').fill(NEW);
    await page.getByTestId('input-confirm-password').fill(NEW);
    await page.getByTestId('button-save-password').click();
    await expect(page.getByText('Current password is incorrect').first()).toBeVisible();

    await page.getByTestId('input-current-password').fill(WORLD_PASSWORD);
    await page.getByTestId('button-save-password').click();
    await expect(page.getByText('Password changed successfully', { exact: true })).toBeVisible();

    await page.context().clearCookies();
    const signIn = (password: string) =>
      page.request.post('/api/auth/login', { data: { username, password } });
    expect((await signIn(WORLD_PASSWORD)).status()).toBe(401);
    await loginWithCredentials(page, username, NEW);
    await expect(page).not.toHaveURL(/\/login/);
  });

  test('sends a verification email', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await openProfile(page);
    await page.getByRole('button', { name: 'Send Verification Email' }).click();
    await expect(page.getByText('Verification email sent! Please check your inbox.', { exact: true })).toBeVisible();
  });
});
