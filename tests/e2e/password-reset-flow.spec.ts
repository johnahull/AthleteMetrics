import { createHash, randomBytes } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import bcrypt from 'bcrypt';
import postgres from 'postgres';
import { loginWithCredentials } from './helpers/auth';

/**
 * Password reset pages. The request form is tested with a mocked answer: the real endpoint allows 5 requests per
 * 15 minutes for each IP, and tests/integration covers it. The reset itself is real, with a token written to the database.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';

test.use({ storageState: { cookies: [], origins: [] } });

const answer = (page: Page, status: number, body: object) =>
  page.route('**/api/auth/forgot-password', (route) => route.fulfill({ status, json: body }));

async function submitRequest(page: Page) {
  await page.goto(`${BASE_URL}/forgot-password`);
  await page.locator('#email').fill('someone@example.com');
  await page.getByRole('button', { name: 'Send Reset Link' }).click();
}

test.describe('Password reset request', () => {
  test('is reached from the sign-in page and leads back to it', async ({ page }) => {
    await page.goto(`${BASE_URL}/login`);
    await page.getByText(/forgot password/i).click();
    await expect(page).toHaveURL(/\/forgot-password/);
    await page.getByRole('button', { name: 'Back to Sign In' }).click();
    await expect(page).toHaveURL(/\/(enhanced-)?login$/);
  });

  test('needs an email address', async ({ page }) => {
    await page.goto(`${BASE_URL}/forgot-password`);
    await expect(page.getByRole('button', { name: 'Send Reset Link' })).toBeDisabled();
  });

  test('does not say whether the account exists, and offers another email', async ({ page }) => {
    await answer(page, 200, { success: true });
    await submitRequest(page);
    await expect(page.getByText('Check Your Email')).toBeVisible();
    await expect(page.getByText(/if an account with/i)).toBeVisible();
    await expect(page.getByText(/expire in 1 hour/i)).toBeVisible();
    await page.getByRole('button', { name: 'Send Another Reset Email' }).click();
    await expect(page.locator('#email')).toHaveValue('');
  });

  test('disables the form while sending', async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/auth/forgot-password', async (route) => {
      await held;
      await route.fulfill({ json: { success: true } });
    });
    await submitRequest(page);
    await expect(page.getByRole('button', { name: /sending reset link/i })).toBeDisabled();
    await expect(page.locator('#email')).toBeDisabled();
    release();
    await expect(page.getByText('Check Your Email')).toBeVisible();
  });

  test('explains the rate limit and a lost connection', async ({ page }) => {
    await answer(page, 429, { message: 'Too many requests' });
    await submitRequest(page);
    await expect(page.getByText(/too many attempts/i)).toBeVisible();

    await page.unroute('**/api/auth/forgot-password');
    await page.route('**/api/auth/forgot-password', (route) => route.abort());
    await page.getByRole('button', { name: 'Send Reset Link' }).click();
    await expect(page.getByText(/check your connection/i)).toBeVisible();
  });
});

test.describe('Password reset link', () => {
  test('without a token asks for a new link', async ({ page }) => {
    await page.goto(`${BASE_URL}/reset-password`);
    await expect(page.getByText('Invalid Reset Link')).toBeVisible();
    await expect(page.getByRole('link', { name: /request a new password reset link/i })).toBeVisible();
  });

  test('with an unknown token is refused', async ({ page }) => {
    await page.goto(`${BASE_URL}/reset-password?token=not-a-token`);
    await expect(page.getByText('Invalid Reset Link')).toBeVisible();
    await expect(page.locator('#password')).toHaveCount(0);
  });

  test('sets a new password once', async ({ page }) => {
    const url = process.env.DATABASE_URL;
    test.skip(!url, 'DATABASE_URL is required to write a reset token');
    const sql = postgres(url!, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url!) ? false : 'require' });
    const username = `e2e_reset_${Date.now().toString(36)}`;
    const token = randomBytes(32).toString('hex');
    const oldPassword = 'OldPass-4821!';
    const newPassword = 'NewPass-9134!';
    try {
      const [user] = await sql`INSERT INTO users (username, first_name, last_name, full_name, emails, password, is_email_verified, birth_date)
        VALUES (${username}, 'Reset', 'Test', 'Reset Test', ${[`${username}@example.com`]}, ${await bcrypt.hash(oldPassword, 10)}, true, '1990-01-01') RETURNING id`;
      await sql`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
        VALUES (${user.id}, ${createHash('sha256').update(token).digest('hex')}, now() + interval '1 hour')`;

      await page.goto(`${BASE_URL}/reset-password?token=${token}`);
      await page.locator('#password').fill(newPassword);
      await page.locator('#confirmPassword').fill('Different-9134!');
      await expect(page.getByText(/passwords do not match/i).first()).toBeVisible();
      await expect(page.locator('button[type="submit"]')).toBeDisabled();
      await page.locator('#confirmPassword').fill(newPassword);
      await page.locator('button[type="submit"]').click();
      await expect(page.getByText('Password Reset Successfully')).toBeVisible();

      await loginWithCredentials(page, username, oldPassword, false);
      await loginWithCredentials(page, username, newPassword);

      await page.goto(`${BASE_URL}/reset-password?token=${token}`);
      await expect(page.getByText('Invalid Reset Link')).toBeVisible();
    } finally {
      await sql`DELETE FROM users WHERE username = ${username}`;
      await sql.end();
    }
  });
});
