import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * PARENT INVITATION E2E Tests (AM-FEAT-038)
 *
 * A new parent accepts an invitation, lands on the parent dashboard without joining the organization, and is asked to
 * verify their email. The invitation link is only in the API response when the email could not be sent, so the test is
 * skipped where email works; that case (address proven by the emailed link) is in
 * tests/integration/parent-link-access.test.ts.
 */

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const PASSWORD = 'ParentPass1!x';

test.describe('Parent invitation', () => {
  test('a new parent lands on the parent dashboard and gets no organization', async ({ page, browser }) => {
    await loginAsDefaultUser(page);
    const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const orgs = (await (await page.request.get(`${BASE_URL}/api/organizations`)).json()) as Array<{ id: string; isActive?: boolean }>;
    const org = orgs.find((o) => o.isActive !== false)
      ?? await (await page.request.post(`${BASE_URL}/api/organizations`, { data: { name: `ParentOrg_${tag}` } })).json();
    const childResponse = await page.request.post(`${BASE_URL}/api/athletes`, {
      data: { firstName: 'Invited', lastName: `Child${tag}`, birthYear: 2010, sports: ['Track'], status: 'active', organizationId: org.id },
    });
    expect(childResponse.ok()).toBeTruthy();
    const child = await childResponse.json();
    const parentContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    let parentId: string | undefined;
    try {
      const invited = await page.request.post(`${BASE_URL}/api/invitations`, {
        data: { email: `e2e_parent_${tag}@example.com`, role: 'parent', athleteId: child.id, organizationId: org.id, teamIds: [] },
      });
      expect(invited.status()).toBe(201);
      const { inviteLink } = await invited.json();
      test.skip(!inviteLink, 'email is configured here, so the link goes to the mailbox only');

      const parent = await parentContext.newPage();
      await parent.goto(`${BASE_URL}/accept-invitation?${new URL(inviteLink).searchParams}`);
      await parent.getByTestId('input-first-name').fill('Invited');
      await parent.getByTestId('input-last-name').fill('Parent');
      await parent.getByLabel('Date of Birth').fill('1985-01-01');
      await parent.getByTestId('input-username').fill(`e2eparent${tag}`);
      await parent.getByTestId('input-password').fill(PASSWORD);
      await parent.getByTestId('input-confirm-password').fill(PASSWORD);
      await parent.getByTestId('checkbox-terms-accepted').click();
      await parent.getByTestId('button-accept-invitation').click();

      await expect(parent).toHaveURL(/\/parent-dashboard$/);
      await expect(parent.getByText(/verify your email address/i)).toBeVisible();
      const me = await (await parent.request.get(`${BASE_URL}/api/auth/me`)).json();
      parentId = me.user.id;
      expect(me.user.role).toBe('parent');
      expect(await (await parent.request.get(`${BASE_URL}/api/auth/me/organizations`)).json()).toEqual([]);

      // The organization dashboard is not theirs
      await parent.goto(`${BASE_URL}/dashboard`);
      await expect(parent).toHaveURL(/\/parent-dashboard$/);
    } finally {
      await parentContext.close();
      if (parentId) await page.request.delete(`${BASE_URL}/api/users/${parentId}`);
      await page.request.delete(`${BASE_URL}/api/athletes/${child.id}`);
    }
  });
});
