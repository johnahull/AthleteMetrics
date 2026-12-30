import { test, expect, type Page } from '@playwright/test';
import { api, createWorld, type World } from './helpers/world';

/** Athlete goals: create with the wizard, abandon, mark complete. The page has no edit or delete. */

let world: World;

test.beforeAll(async () => {
  world = await createWorld('Athlete goals');
});

test.afterAll(() => world?.remove());

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** Opens the wizard and picks a manual target for the metric named. */
async function startTargetGoal(page: Page, metric: RegExp) {
  await page.getByRole('button', { name: 'Set New Goal' }).click();
  const wizard = page.getByRole('dialog').first();
  await wizard.getByRole('button', { name: metric }).click();
  await wizard.getByRole('button', { name: 'Target Value' }).click();
  return wizard;
}

test('an athlete sets a goal and later abandons it', async ({ page }) => {
  await world.signIn(page, 'athlete');
  await page.goto('/my-dashboard');
  await page.getByRole('link', { name: 'My Goals' }).first().click();
  await expect(page).toHaveURL(/\/my-goals$/);

  const wizard = await startTargetGoal(page, /Vertical Jump/i);
  const create = wizard.getByRole('button', { name: /Create Goal/ });
  await wizard.getByLabel('Target Value').fill('20');
  await expect(wizard.getByText('Target should be better (higher) than your current best')).toBeVisible();
  await expect(create).toBeDisabled();
  await wizard.getByLabel('Target Value').fill('36');
  await wizard.getByLabel('Target Date').fill(inDays(90));
  await create.click();

  const card = page.getByTestId('goal-progress-card');
  await expect(card.getByTestId('goal-target')).toContainText('36');
  await expect(card.getByTestId('goal-current')).toContainText('30');
  await page.reload();
  await expect(card.getByTestId('goal-status-badge')).toHaveText('Active');

  await card.getByRole('button', { name: 'Abandon' }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('tab', { name: /Completed \(1\)/ }).click();
  await expect(card.getByTestId('goal-status-badge')).toHaveText('Abandoned');
});

test('a reached goal can be marked complete', async ({ page }) => {
  await world.signIn(page, 'athlete');
  // The app never moves a goal's current value from new results, so the reached value is sent with the goal
  await api(page, 'post', '/api/goals', {
    metric: 'FLY10_TIME', goalType: 'target_value', targetValue: 1.15, baselineValue: 1.2, currentValue: 1.1, targetDate: inDays(30),
  });
  await page.goto('/my-goals');

  const card = page.getByTestId('goal-progress-card').filter({ hasText: '1.15' });
  await card.getByRole('button', { name: 'Mark Complete' }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('tab', { name: /Completed/ }).click();
  await expect(card.getByTestId('goal-status-badge')).toHaveText('Achieved');
});

test('the wizard fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await world.signIn(page, 'athlete');
  await page.goto('/my-goals');

  const wizard = await startTargetGoal(page, /10-Yard Fly/i);
  await expect(wizard.getByLabel('Target Value')).toBeInViewport();
  await wizard.getByLabel('Target Date').scrollIntoViewIfNeeded();
  await expect(wizard.getByLabel('Target Date')).toBeInViewport();
});

test('a coach has no goals page of their own', async ({ page }) => {
  await world.signIn(page, 'coach');
  await page.goto('/my-goals');
  await expect(page).toHaveURL(/\/dashboard$/);
});
