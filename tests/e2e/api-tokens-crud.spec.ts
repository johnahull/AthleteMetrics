import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * AI AGENT ACCESS E2E Tests (AM-FEAT-036)
 *
 * - API tokens: create with the account password, shown once with the `claude mcp add` command, revoke
 * - Pending AI entries page: select rows and verify them
 *
 * The token test needs a user who is a coach or org admin of some organization (the card is hidden otherwise, and the
 * server answers 403): it skips itself when the default E2E user is not one. The pending-entries test stubs the two
 * measurement endpoints, because an AI-pushed row can only be created through the MCP endpoint with a real token.
 * Run locally until the E2E suite is green (#490).
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';

// loginAsDefaultUser signs in with the shared TESTING_/STAGING_ credentials, so tokens need that user's real password
const password = process.env.TESTING_PASSWORD || process.env.STAGING_PASSWORD || '';

test.describe('API tokens', () => {
  test('create a token, see it once, then revoke it', async ({ page }) => {
    test.skip(!password, 'TESTING_PASSWORD or STAGING_PASSWORD is not set');
    await loginAsDefaultUser(page);
    await page.goto(`${BASE_URL}/notification-settings`);

    const card = page.getByTestId('api-tokens-card');
    if (!(await card.waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false))) {
      test.skip(true, 'The default E2E user is not a coach or org admin, so it cannot hold API tokens');
    }

    const name = `e2e-token-${Date.now().toString(36)}`;
    await page.getByTestId('create-api-token').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Account password').fill(password);
    await dialog.getByTestId('submit-api-token').click();

    // The secret and the command are shown once
    const secret = (await dialog.getByTestId('new-token-value').textContent()) ?? '';
    expect(secret.length).toBeGreaterThan(20);
    await expect(dialog.getByTestId('mcp-command')).toContainText(`/mcp --header "Authorization: Bearer ${secret}"`);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();

    // The list shows the token by name and prefix, never the secret
    const row = card.getByTestId('api-token-row').filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Read only');
    await expect(card).not.toContainText(secret);

    await page.reload();
    await expect(card.getByTestId('api-token-row').filter({ hasText: name })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(secret);

    // Revoke asks for confirmation
    await row.getByRole('button', { name: `Revoke ${name}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(card.getByTestId('api-token-row').filter({ hasText: name })).toHaveCount(0);
  });
});

test.describe('Pending AI entries', () => {
  // The app's service worker serves these fetches, which page.route cannot intercept
  test.use({ serviceWorkers: 'block' });

  test('verify the selected entries and refresh the list', async ({ page }) => {
    await loginAsDefaultUser(page);

    let pending = [
      { id: '11111111-1111-4111-8111-111111111111', name: 'Ann Stub' },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Bob Stub' },
    ];
    const row = (p: { id: string; name: string }) => ({
      id: p.id, date: '2026-12-01', metric: 'VERTICAL_JUMP', value: 24.5, units: 'in',
      createdAt: '2026-12-02T10:00:00.000Z', user: { id: `a-${p.id}`, fullName: p.name },
    });
    let verifiedIds: string[] = [];
    await page.route('**/api/measurements?*pendingAiEntries=true*', (route) => route.fulfill({ json: pending.map(row) }));
    await page.route('**/api/measurements/bulk-verify', (route) => {
      verifiedIds = route.request().postDataJSON().measurementIds;
      pending = pending.filter((p) => !verifiedIds.includes(p.id));
      return route.fulfill({ json: { verified: verifiedIds.length, failed: 0, errors: [] } });
    });

    await page.goto(`${BASE_URL}/pending-ai-entries`);
    const rows = page.getByTestId('pending-entry-row');
    const notACoach = page.getByTestId('not-a-coach');
    await expect(rows.first().or(notACoach)).toBeVisible({ timeout: 15000 });
    test.skip(await notACoach.isVisible(), 'The default E2E user is not a coach or org admin of any organization');
    await expect(rows).toHaveCount(2);

    await expect(page.getByTestId('verify-selected')).toBeDisabled();
    await page.getByRole('checkbox', { name: 'Select all' }).click();
    await page.getByTestId('verify-selected').click();

    await expect.poll(() => verifiedIds.length).toBe(2);
    await expect(page.getByTestId('no-pending-entries')).toBeVisible();
  });
});
