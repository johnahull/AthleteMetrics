import { test, expect, type Page } from '@playwright/test';
import { createWorld, api, type World, type WorldRole } from './helpers/world';

/**
 * Wellness questionnaires: a coach builds a template, sends it, the athlete answers through the
 * public magic link, and the answer reaches the coach's dashboard and analytics. Scheduled and
 * recurring sends are created from the same dialog. Anytime requests have their own spec.
 */

let world: World;

async function signIn(page: Page, role: WorldRole = 'coach') {
  await world.signIn(page, role);
  await api(page, 'put', '/api/profile/onboarding-status', { completed: true });
}

async function openTab(page: Page, name: string) {
  await page.goto('/wellness');
  await page.getByRole('tab', { name, exact: true }).click();
}

const QUESTIONS = [
  { id: 'energy', type: 'scale', label: 'Energy level', scaleMin: 1, scaleMax: 5, minLabel: 'Low', maxLabel: 'High', required: true },
  { id: 'sore', type: 'boolean', label: 'Are you sore?', required: true },
  { id: 'notes', type: 'text', label: 'Anything else?', maxLength: 500, required: false },
];

async function chooseAthlete(page: Page) {
  const modal = page.getByTestId('request-modal');
  await modal.getByPlaceholder(/^Search /).fill(world.users.athlete.name);
  await modal.locator(`#athlete-${world.users.athlete.id}`).click();
}

async function openRequestModal(page: Page, templateName: string) {
  await openTab(page, 'Requests');
  await page.getByTestId('button-send-request').click();
  await page.getByTestId('request-modal').getByTestId('select-template').click();
  await page.getByRole('option', { name: templateName }).click();
}

test.describe.serial('Wellness flows', () => {
  let templateName: string;

  test.beforeAll(async ({ browser }) => {
    world = await createWorld('Wellness Flows');
    templateName = `Daily ${world.tag}`;
    const page = await browser.newPage();
    await signIn(page);
    await api(page, 'post', `/api/organizations/${world.org.id}/wellness/templates`, {
      name: templateName,
      isActive: true,
      config: { questions: QUESTIONS },
    });
    await page.close();
  });

  test.afterAll(async () => {
    await world?.remove();
  });

  test('coach creates, edits, reorders and deletes a template', async ({ page }) => {
    const name = `Built ${world.tag}`;
    await signIn(page);
    await openTab(page, 'Templates');
    await page.getByTestId('button-add-template').click();
    const builder = page.getByTestId('template-builder');

    // Neither a name nor a question: nothing is saved
    await builder.getByRole('button', { name: /^(Save|Create) Template$/ }).click();
    await expect(builder.getByText(/name is required|at least/i).first()).toBeVisible();

    await builder.getByTestId('input-template-name').fill(name);
    await builder.getByTestId('select-category').click();
    await page.getByRole('option', { name: 'Recovery' }).click();
    await builder.getByTestId('input-new-tag').fill('e2e-tag');
    await builder.getByTestId('button-add-tag').click();
    await expect(builder.getByText('e2e-tag')).toBeVisible();

    for (const label of ['First question', 'Second question']) {
      await builder.getByTestId('button-add-question').click();
      await page.getByTestId('input-question-label').fill(label);
      await page.getByTestId('button-save-question').click();
    }
    // Move the second question above the first
    await builder.getByRole('button', { name: '↑' }).nth(1).click();
    await builder.getByRole('button', { name: /^(Save|Create) Template$/ }).click();
    await expect(builder).toBeHidden();

    const stored = async () => (await api(page, 'get', `/api/organizations/${world.org.id}/wellness/templates?activeOnly=false`))
      .find((t: { name: string }) => t.name.startsWith(name));
    const created = await stored();
    expect(created.category).toBe('recovery');
    expect(created.tags).toEqual(['e2e-tag']);
    expect(created.config.questions.map((q: { label: string }) => q.label)).toEqual(['Second question', 'First question']);

    const card = page.getByTestId(`template-card-${created.id}`);
    await card.getByRole('button').click();
    await page.getByTestId(`button-edit-template-${created.id}`).click();
    await builder.getByTestId('input-template-name').fill(`${name} v2`);
    await builder.getByRole('button', { name: /^(Save|Update) Template$/ }).click();
    await expect(card).toContainText(`${name} v2`);

    page.once('dialog', dialog => dialog.accept());
    await card.getByRole('button').click();
    await page.getByTestId(`button-delete-template-${created.id}`).click();
    await expect(card).toHaveCount(0);
  });

  test('magic link request: athlete answers it signed out, coach sees it and cancels', async ({ page, browser }) => {
    await signIn(page);
    await openRequestModal(page, templateName);
    await chooseAthlete(page);
    const posted = page.waitForResponse(r => /\/wellness\/requests$/.test(r.url()) && r.request().method() === 'POST');
    await page.getByTestId('button-send-request-submit').click();
    const request = await (await posted).json();
    const row = page.getByTestId(`request-row-${request.id}`);
    await expect(row).toContainText(templateName);
    await expect(page.getByTestId(`request-status-${request.id}`)).toHaveText('active');

    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const athlete = await context.newPage();
    await athlete.goto(`/wellness/submit/${request.publicToken}`);
    const submit = athlete.getByRole('button', { name: 'Submit' });
    await submit.click();
    await expect(athlete.getByText('This question is required')).toHaveCount(2);
    await expect(athlete.getByText('Please select your name').first()).toBeVisible();

    await athlete.getByTestId('athlete-selector').click();
    await athlete.getByRole('option', { name: world.users.athlete.name }).click();
    await athlete.getByRole('slider').press('ArrowRight');
    await athlete.getByRole('button', { name: 'Yes' }).click();
    await athlete.getByTestId('question-text').getByRole('textbox').fill('Slept well');
    await expect(athlete.getByTestId('progress-indicator')).toContainText('3 of 3 questions answered');

    // The draft survives a reload
    await expect.poll(() => athlete.evaluate(() => Object.values(localStorage).join())).toContain('Slept well');
    await athlete.reload();
    await expect(athlete.getByTestId('question-text').getByRole('textbox')).toHaveValue('Slept well');

    await athlete.getByTestId('athlete-selector').click();
    await athlete.getByRole('option', { name: world.users.athlete.name }).click();
    await submit.click();
    await expect(athlete.getByText('Thank you for completing the wellness questionnaire')).toBeVisible();
    await context.close();

    await openTab(page, 'Dashboard');
    await expect(page.locator('input[type="date"]')).toHaveValue(await page.evaluate(() => new Date().toLocaleDateString('en-CA')));
    await expect(page.getByText(world.team.name).first()).toBeVisible();
    await expect(page.getByText(/1 of 2 athletes/)).toBeVisible();

    await page.getByRole('button', { name: /View Athletes/ }).click();
    await expect(page.getByRole('cell', { name: world.users.athlete.name })).toBeVisible();
    await page.getByRole('button', { name: 'Hide Athletes' }).click();
    await expect(page.getByRole('cell', { name: world.users.athlete.name })).toHaveCount(0);

    const date = page.locator('input[type="date"]');
    const today = await date.inputValue();
    await date.fill('2021-06-01');
    await expect(page.getByText('0 of 2 athletes')).toBeVisible();
    await page.getByRole('button', { name: 'Clear Filters' }).click();
    await expect(date).toHaveValue(today);

    await page.getByRole('tab', { name: 'Analytics', exact: true }).click();
    await expect(page.getByTestId('summary-cards-section')).toBeVisible();
    const heatmap = page.getByTestId('section-team-heatmap');
    await expect(heatmap).toContainText(`${templateName} - Team Wellness Heatmap`);
    await expect(heatmap.getByRole('cell', { name: world.users.athlete.name })).toBeVisible();

    await page.getByRole('tab', { name: 'Requests', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByTestId(`button-cancel-request-${request.id}`).click();
    await expect(page.getByTestId(`request-status-${request.id}`)).toHaveText('cancelled');
    await expect(page.getByTestId(`button-cancel-request-${request.id}`)).toHaveCount(0);
  });

  test('coach schedules a one-time and a recurring send', async ({ page }) => {
    await signIn(page);
    await openRequestModal(page, templateName);
    await chooseAthlete(page);
    const modal = page.getByTestId('request-modal');
    await modal.getByTestId('send-mode-schedule').click();
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await modal.getByTestId('input-scheduled-datetime').fill(`${tomorrow}T09:00`);
    const posted = page.waitForResponse(r => /\/wellness\/requests$/.test(r.url()) && r.request().method() === 'POST');
    await modal.getByTestId('button-send-request-submit').click();
    const request = await (await posted).json();
    expect(request.status).toBe('scheduled');
    await expect(page.getByTestId(`request-status-${request.id}`)).toHaveText('scheduled');

    await openRequestModal(page, templateName);
    await chooseAthlete(page);
    await modal.getByTestId('send-mode-recurring').click();
    await modal.getByTestId('select-recurrence-type').click();
    await page.getByRole('option', { name: 'Weekly' }).click();
    // Mon, Wed, Fri are preselected
    await modal.getByTestId('day-toggle-5').click();
    await modal.getByTestId('input-schedule-time').fill('07:30');
    await modal.getByTestId('input-max-occurrences').fill('4');
    await modal.getByTestId('button-send-request-submit').click();
    await expect(modal).toBeHidden();

    const schedules = await api(page, 'get', `/api/organizations/${world.org.id}/wellness/schedules`);
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({ recurrenceType: 'weekly', daysOfWeek: [1, 3], scheduledTime: '07:30', maxOccurrences: 4 });
  });

  test('a link that matches no request shows an error instead of a form', async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.goto(`/wellness/submit/no-such-token-${world.tag}`);
    await expect(page.getByRole('alert')).toContainText('Wellness request not found');
    await expect(page.getByRole('button', { name: 'Submit' })).toHaveCount(0);
    await context.close();
  });
});
