import { test, expect, type Page } from '@playwright/test';
import { createWorld, api, type World } from './helpers/world';

/**
 * Joining an organization: the org admin's membership settings, a join code or the public directory,
 * cancelling a request, and the admin's approval or rejection. Register-from-a-join-link is in
 * join-by-code-signup.spec.ts.
 */

let club: World;
let visitor: World;

async function signIn(page: Page, world: World, role: 'org_admin' | 'coach' | 'athlete') {
  await world.signIn(page, role);
  await api(page, 'put', '/api/profile/onboarding-status', { completed: true });
}

test.describe.serial('Membership', () => {
  let joinCode: string;

  test.beforeAll(async () => {
    club = await createWorld('Join Club', { athletes: 1, measurements: false });
    visitor = await createWorld('Join Visitor', { athletes: 1, measurements: false });
  });

  test.afterAll(async () => {
    await club?.remove();
    await visitor?.remove();
  });

  test('org admin generates a join code and switches the membership settings', async ({ page }) => {
    await signIn(page, club, 'org_admin');
    await page.goto(`/organizations/${club.org.id}/settings/admin`);

    const code = page.locator('input[readonly]').first();
    await expect(code).toHaveValue('Not generated');
    await page.getByRole('button', { name: 'Random' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Generate' }).click();
    await expect(code).toHaveValue(/^[A-Z0-9]{4,20}$/);
    joinCode = await code.inputValue();

    const accept = page.getByTestId('toggle-accept-requests');
    const directory = page.getByTestId('toggle-public-directory');
    const autoApprove = page.getByTestId('toggle-auto-approve');

    await accept.click();
    await expect(page.getByText('Not Accepting Requests')).toBeVisible();
    await expect(directory).toBeDisabled();
    await expect(autoApprove).toBeDisabled();

    await accept.click();
    await expect(page.getByText('Accepting Requests', { exact: true })).toBeVisible();
    await expect(page.getByText('Private', { exact: true })).toBeVisible();
    await directory.click();
    await expect(page.getByText('Listed in Directory')).toBeVisible();
    await expect(directory).toBeChecked();
    await expect(page.getByText('Manual Approval')).toBeVisible();
  });

  test('a coach is refused the organization settings', async ({ page }) => {
    await signIn(page, club, 'coach');
    await page.goto(`/organizations/${club.org.id}/settings/admin`);
    await expect(page.getByText('Only organization administrators can access these settings.')).toBeVisible();
    await expect(page.getByTestId('toggle-accept-requests')).toHaveCount(0);
  });

  test('a signed-out visitor with a join link is asked to log in', async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.goto(`/join/${joinCode}`);
    await expect(page.getByText(`Join ${club.org.name}`)).toBeVisible();
    await expect(page.getByText('Please log in or create an account to request membership')).toBeVisible();
    await page.getByRole('button', { name: 'Log In' }).click();
    await expect(page).toHaveURL(new RegExp(`/login\\?redirect=/join/${joinCode}`));
    await context.close();
  });

  test('athlete requests by join code and cancels the request', async ({ page }) => {
    await signIn(page, visitor, 'athlete');
    await page.goto('/join');
    const code = page.getByPlaceholder('Enter code (e.g., ABC12345)');

    await code.fill('NOSUCHCODE');
    await page.getByRole('button', { name: 'Look Up' }).click();
    await expect(page.getByText('Invalid Code', { exact: true })).toBeVisible();

    await code.fill(joinCode);
    await page.getByRole('button', { name: 'Look Up' }).click();
    await expect(page.getByRole('heading', { name: club.org.name })).toBeVisible();
    await page.getByRole('button', { name: 'Request to Join' }).click();

    await expect(page).toHaveURL(/\/my-requests/);
    await expect(page.getByRole('heading', { name: club.org.name })).toBeVisible();
    await expect(page.getByText('Pending', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /cancel/i }).click();
    await expect(page.getByRole('heading', { name: 'Pending Requests' })).toHaveCount(0);
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  });

  test('org admin rejects a directory request with a reason, then approves a second one', async ({ page, browser }) => {
    const athletePage = await (await browser.newContext()).newPage();
    await signIn(athletePage, visitor, 'athlete');
    await signIn(page, club, 'org_admin');

    const requestFromDirectory = async () => {
      await athletePage.goto('/join');
      await athletePage.getByRole('tab', { name: 'Browse Directory' }).click();
      await athletePage.getByPlaceholder('Search by name, location...').fill(club.org.name);
      await expect(athletePage.getByRole('heading', { name: club.org.name })).toBeVisible();
      await athletePage.getByRole('button', { name: 'Request', exact: true }).click();
      await expect(athletePage).toHaveURL(/\/my-requests/);
    };
    const requester = () => page.getByRole('region', { name: club.org.name });

    await requestFromDirectory();
    await page.goto('/user-management');
    await expect(requester()).toContainText(visitor.users.athlete.name);
    await requester().getByRole('button', { name: 'Reject' }).click();
    await requester().getByPlaceholder('Reason (optional)').fill('Season is full');
    await requester().getByRole('button', { name: 'Confirm' }).click();
    await expect(requester()).toHaveCount(0);

    await athletePage.reload();
    await expect(athletePage.getByText('Season is full')).toBeVisible();

    await requestFromDirectory();
    await page.reload();
    await requester().getByRole('button', { name: 'Approve' }).click();
    await expect(requester()).toHaveCount(0);

    // Now a member: the same code no longer offers a request
    await athletePage.goto('/join');
    await athletePage.getByPlaceholder('Enter code (e.g., ABC12345)').fill(joinCode);
    await athletePage.getByRole('button', { name: 'Look Up' }).click();
    await expect(athletePage.getByText("You're already a member of this organization as Athlete.")).toBeVisible();
    await expect(athletePage.getByRole('button', { name: 'Request to Join' })).toHaveCount(0);
    await athletePage.context().close();
  });
});
