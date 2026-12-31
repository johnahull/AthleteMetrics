import { test, expect, type Page } from '@playwright/test';
import { createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/**
 * Staff invitations on the organization page: the form, the email status of a pending invitation and
 * resending an expired one. API rules are in tests/integration/invitation-*.test.ts.
 */

test.use({ storageState: { cookies: [], origins: [] } });

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Invitation Status', { athletes: 1, measurements: false });
});

test.afterAll(async () => {
  if (!world) return;
  const sql = connect();
  try {
    await sql`DELETE FROM invitations WHERE organization_id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
  await world.remove();
});

async function invite(page: Page, email: string): Promise<{ id: string; emailSent: boolean; inviteLink: string }> {
  await world.signIn(page, 'org_admin');
  await page.goto(`/organizations/${world.org.id}`);
  await page.getByTestId('button-manage-users').click();
  await page.getByRole('tab', { name: 'Send Invitation' }).click();
  await page.getByTestId('input-invite-first-name').fill('Ina');
  await page.getByTestId('input-invite-last-name').fill('Vited');
  await page.getByTestId('input-invite-email').fill(email);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/invitations') && r.request().method() === 'POST'),
    page.getByTestId('button-send-invitation').click(),
  ]);
  expect(response.status()).toBe(201);
  return response.json();
}

test.describe('Invitation email status', () => {
  test('the form refuses missing names and a bad email', async ({ page }) => {
    await world.signIn(page, 'org_admin');
    await page.goto(`/organizations/${world.org.id}`);
    await page.getByTestId('button-manage-users').click();
    await page.getByRole('tab', { name: 'Send Invitation' }).click();
    let posted = false;
    page.on('request', r => { if (r.url().endsWith('/api/invitations') && r.method() === 'POST') posted = true; });

    await page.getByTestId('button-send-invitation').click();
    await expect(page.getByText('First name is required')).toBeVisible();
    await expect(page.getByText('Last name is required')).toBeVisible();

    await page.getByTestId('input-invite-first-name').fill('Ina');
    await page.getByTestId('input-invite-last-name').fill('Vited');
    const email = page.getByTestId('input-invite-email');
    await email.fill('not-an-address');
    await page.getByTestId('button-send-invitation').click();
    await expect(email).toHaveJSProperty('validity.valid', false);
    expect(posted).toBe(false);
  });

  test('a new invitation is listed with its email status and can be resent once expired', async ({ page }) => {
    const email = `invite_${world.tag}@example.com`;
    const invitation = await invite(page, email);
    const status = invitation.emailSent ? 'sent' : 'not-sent';
    await expect(page.getByText(invitation.emailSent ? `Invitation email sent to ${email}` : new RegExp(`Invitation created for ${email}`)).first()).toBeVisible();

    await page.goto(`/organizations/${world.org.id}`);
    const indicator = page.getByTestId(`email-status-${status}-${invitation.id}`);
    await indicator.hover();
    await expect(page.getByRole('tooltip')).toContainText(invitation.emailSent ? 'Email sent' : 'Email not sent');
    await expect(page.getByTestId(`resend-invitation-${invitation.id}`)).toHaveCount(0);

    const sql = connect();
    try {
      await sql`UPDATE invitations SET expires_at = now() - interval '1 day' WHERE id = ${invitation.id}`;
    } finally {
      await sql.end();
    }
    await page.reload();
    await expect(page.getByText('Coach (Expired)')).toBeVisible();
    await page.getByTestId(`resend-invitation-${invitation.id}`).click();
    await expect(page.getByText(new RegExp(`Invitation (email resent to|extended for) ${email}`)).first()).toBeVisible();
    await expect(page.getByText('Coach (Expired)')).toHaveCount(0);
  });

  test('copying gives a new link that opens the invitation, and the earlier link stops working', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const invitation = await invite(page, `copy_${world.tag}@example.com`);
    await page.goto(`/organizations/${world.org.id}`);
    const copy = page.getByTestId(`copy-invitation-${invitation.id}`);
    await copy.hover();
    await expect(page.getByRole('tooltip')).toContainText('Earlier links, also emailed ones, stop working');
    await copy.click();
    await expect(page.getByText('Copied to clipboard', { exact: true })).toBeVisible();
    await expect(page.getByText(/Earlier links no longer work/).first()).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());

    await context.clearCookies();
    await page.goto(link);
    await expect(page.getByText(`copy_${world.tag}@example.com`)).toBeVisible();
    const earlier = await page.request.get(`/api/invitations/${new URL(invitation.inviteLink).searchParams.get('token')}`);
    expect(earlier.status()).toBe(404);
  });
});
