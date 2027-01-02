import { test, expect, type Browser, type Page } from '@playwright/test';
import { createWorld, api, WORLD_PASSWORD, type World, type WorldRole } from './helpers/world';

/**
 * Anytime (standing) wellness requests (AM-FEAT-027): a coach sends one, the athlete answers it
 * from "Anytime check-ins" as often as they like (a same-day resubmit replaces the day's entry),
 * the dashboard strip offers it without calling it due and says when today's entry is in, the coach sees day compliance, and a
 * signed-out visit to its link asks to sign in.
 */

let world: World;

async function signIn(page: Page, role: WorldRole): Promise<void> {
  await world.signIn(page, role);
  // The onboarding tour overlay would intercept clicks on a first login
  await api(page, 'put', '/api/profile/onboarding-status', { completed: true });
}

async function newSignedInPage(browser: Browser, role: WorldRole): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, role);
  return page;
}

async function openRequestsTab(page: Page): Promise<void> {
  await page.goto('/wellness');
  await page.getByRole('tab', { name: 'Requests' }).click();
}

/** Answer the template's required scale question and submit; expects the standing success card */
async function submitCheckIn(page: Page): Promise<boolean> {
  await expect(page.getByTestId('standing-replace-note')).toBeVisible();
  await expect(page.getByTestId('standing-replace-note')).toContainText('not monitored in real time');
  // Standing requests use the signed-in athlete: no name picker
  await expect(page.getByTestId('athlete-selector')).toHaveCount(0);
  const slider = page.getByRole('slider').first();
  await slider.focus();
  await slider.press('ArrowRight');
  const submitted = page.waitForResponse(
    r => r.url().includes('/api/wellness/responses') && r.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Submit' }).click();
  const response = await submitted;
  expect(response.status()).toBe(201);
  await expect(page.getByTestId('standing-submit-success')).toBeVisible();
  return (await response.json()).replaced;
}

test.describe.serial('Wellness Anytime requests', () => {
  test.setTimeout(90 * 1000);

  let requestId: string;
  let publicToken: string;
  let templateName: string;

  test.beforeAll(async ({ browser }) => {
    world = await createWorld('Wellness Anytime');
    templateName = `Anytime Check ${world.tag}`;
    const page = await newSignedInPage(browser, 'coach');
    await api(page, 'post', `/api/organizations/${world.org.id}/wellness/templates`, {
      name: templateName,
      description: 'Anytime E2E template',
      isActive: true,
      config: {
        questions: [
          { id: 'energy', type: 'scale', label: 'How is your energy today?', scaleMin: 1, scaleMax: 5, minLabel: 'Very Low', maxLabel: 'Very High', required: true },
          { id: 'notes', type: 'text', label: 'Anything else?', maxLength: 500, required: false },
        ],
      },
    });
    await page.context().close();
  });

  test.afterAll(async () => {
    await world?.remove();
  });

  test('coach sends an Anytime request to one athlete', async ({ browser }) => {
    const page = await newSignedInPage(browser, 'coach');
    await openRequestsTab(page);

    await page.getByTestId('button-send-request').click();
    const modal = page.getByTestId('request-modal');
    await expect(modal).toBeVisible();

    await modal.getByTestId('select-template').click();
    await page.getByRole('option', { name: templateName }).click();

    await modal.getByTestId('send-mode-anytime').click();
    await expect(modal.getByTestId('anytime-description')).toBeVisible();
    // Anytime requests never expire and are answered by signed-in athletes only
    await expect(modal.getByTestId('input-expiry-date')).toHaveCount(0);
    await expect(modal.getByTestId('radio-magic-link')).toBeDisabled();

    await modal.getByPlaceholder(/^Search /).fill(world.users.athlete.name);
    await modal.locator(`#athlete-${world.users.athlete.id}`).click();

    const created = page.waitForResponse(
      r => /\/wellness\/requests$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST'
    );
    await modal.getByTestId('button-send-request-submit').click();
    const response = await created;
    expect(response.status()).toBe(201);
    const body = await response.json();
    expect(body.isStanding).toBe(true);
    expect(body.distributionMethod).toBe('athlete_account');
    expect(body.expiresAt).toBeNull();
    expect(body.targetAthleteIds).toEqual([world.users.athlete.id]);
    requestId = body.id;
    publicToken = body.publicToken;
    expect(publicToken).toBeTruthy();

    await expect(modal).toBeHidden();
    await expect(page.getByTestId(`request-status-${requestId}`)).toContainText('Anytime');

    await page.context().close();
  });

  test('athlete answers it from Anytime check-ins, twice the same day, from the dashboard strip', async ({ browser }) => {
    const page = await newSignedInPage(browser, 'athlete');

    // Optional and never due: a neutral strip with no dismiss button
    await page.goto('/my-dashboard');
    const strip = page.getByTestId('pending-tasks-banner');
    await expect(strip).toContainText('Best done on waking.');
    await expect(strip.getByTestId('dismiss-banner')).toHaveCount(0);

    await page.goto(`/wellness/my-requests`);
    const anytime = page.getByTestId('anytime-requests-section');
    await expect(anytime).toContainText('Anytime check-ins');
    // (Card titles of organization templates read "Wellness Check-In": the public template
    // endpoint this page uses only serves system templates. Pre-existing, not Anytime-specific.)
    await expect(anytime.getByTestId('wellness-request-card')).toHaveCount(1);
    await expect(page.getByTestId('pending-requests-section')).toHaveCount(0);

    await anytime.getByRole('button', { name: 'Fill out' }).click();
    await expect(page).toHaveURL(new RegExp(`/wellness/submit/${publicToken}$`));
    await expect(page.getByText(templateName).first()).toBeVisible();
    expect(await submitCheckIn(page)).toBe(false);

    // Still listed after a check-in
    await page.getByRole('link', { name: 'Back to my check-ins' }).click();
    await expect(page.getByTestId('anytime-requests-section').getByTestId('wellness-request-card')).toHaveCount(1);

    // A second check-in the same day succeeds and replaces today's entry
    await page.goto(`/wellness/submit/${publicToken}`);
    expect(await submitCheckIn(page)).toBe(true);

    await page.goto('/my-dashboard');
    await expect(page.getByTestId('pending-tasks-banner')).toContainText('Checked in today');
    await expect(page.getByTestId('pending-tasks-banner').getByRole('link', { name: 'Update' })).toBeVisible();

    // Only the live entry is listed: the first one is superseded
    const mine = await (await page.request.get(`/api/wellness/my-responses`)).json();
    expect(mine.responses.filter((r: { requestId: string }) => r.requestId === requestId)).toHaveLength(1);

    await page.context().close();
  });

  test('coach sees day compliance for the Anytime request', async ({ browser }) => {
    const page = await newSignedInPage(browser, 'coach');
    await openRequestsTab(page);
    // Compliance counts COMPLETE UTC days (ending yesterday) since the request was created, so a request
    // created today has none yet; today's entries count from tomorrow. The day-counting itself
    // (two submits on one day = one entry day) is covered by the wellness-compliance unit tests.
    await expect(page.getByTestId(`request-status-${requestId}`)).toContainText('Anytime');
    const completion = page.getByTestId(`completion-text-${requestId}`);
    await expect(completion).toContainText('1 of 1 athlete has answered');
    await expect(completion).toContainText('No complete days yet');

    await page.getByTestId(`request-row-${requestId}`).click();
    const list = page.getByTestId('target-athletes-list');
    await expect(list).toContainText(world.users.athlete.name);
    await expect(list).not.toContainText('No entries yet');
    await page.context().close();
  });

  test('coach sees who a one-time request reaches and who has not responded', async ({ browser }) => {
    const page = await newSignedInPage(browser, 'coach');
    const templates = await api<{ id: string; name: string }[]>(page, 'get', `/api/organizations/${world.org.id}/wellness/templates`);
    const created = await api<{ id: string }>(page, 'post', `/api/organizations/${world.org.id}/wellness/requests`, {
      templateId: templates.find(t => t.name === templateName)!.id,
      distributionMethod: 'athlete_account',
      targetAthleteIds: [world.users.athlete.id],
    });
    await openRequestsTab(page);
    await expect(page.getByTestId(`completion-text-${created.id}`)).toHaveText('0/1 - 0%');

    await page.getByTestId(`request-row-${created.id}`).getByRole('button', { name: templateName }).click();
    const dialog = page.getByTestId('request-detail-modal');
    await expect(dialog.getByTestId('completion-rate')).toHaveText('0/1 - 0%');
    await expect(dialog.getByTestId('target-athletes-list')).toContainText(world.users.athlete.name);
    await expect(dialog).toContainText('No response yet');
    await page.context().close();
  });

  test('a signed-out visit to the request link asks to sign in, then returns to the check-in', async ({ browser }) => {
    // New contexts get the project's signed-in storageState unless told otherwise
    const page = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
    await page.goto(`/wellness/submit/${publicToken}`);
    await expect(page.getByText('Please sign in to submit this check-in')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit' })).toHaveCount(0);

    await page.getByRole('link', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/login\?redirect=/);
    await page.fill('#username, input[name="username"]', world.users.athlete.username);
    await page.fill('#password, input[name="password"]', WORLD_PASSWORD);
    await page.click('button[type="submit"]');

    await page.waitForURL(url => url.pathname === `/wellness/submit/${publicToken}`);
    await expect(page.getByTestId('standing-replace-note')).toBeVisible();
    await expect(page.getByTestId('standing-replace-note')).toContainText('not monitored in real time');
    await page.context().close();
  });
});
