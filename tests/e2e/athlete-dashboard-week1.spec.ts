import { test, expect, Page, Locator } from '@playwright/test';
import { loginAsAthlete } from './helpers/auth';

/**
 * ATHLETE DASHBOARD WEEK 1: E2E Tests
 *
 * Tests verify the Week 1 UX improvements for athlete home page:
 * - AthleteHomeHero with welcome message, streak, last activity
 * - MetricProgressCard with PRs and improvement indicators
 * - LastSessionCard (newest test day in plain sentences) and FourWeekRecapCard
 * - WellnessStatusCard (conditional on wellness enabled)
 * - Mobile-responsive design
 *
 * Prerequisites:
 * - Athlete account with measurements exists
 * - Organization may or may not have wellness enabled
 *
 * NOTE: In CI environments, all roles may use the same admin account.
 * Admin users don't have an athleteId, so /my-dashboard redirects them to /dashboard.
 * Tests will be skipped when the test user isn't actually an athlete.
 */

const BASE_URL = process.env.STAGING_URL || 'http://localhost:5000';
const NOT_ATHLETE = 'Test user is not an athlete (redirected away from /my-dashboard)';
const NO_VERIFIED_DATA = 'Seeded athlete has no verified results, so the dashboard shows the empty state';

/**
 * Helper to navigate to my-dashboard and check if user is actually an athlete.
 * Returns true if on my-dashboard, false if redirected (user isn't an athlete).
 */
async function navigateToAthleteDashboard(page: Page): Promise<boolean> {
  await page.goto(`${BASE_URL}/my-dashboard`);
  await page.waitForLoadState('networkidle');

  // Give time for any redirect to complete
  await page.waitForTimeout(500);

  // Check if we're still on my-dashboard or were redirected
  const url = page.url();
  if (!url.includes('/my-dashboard')) {
    console.log('User is not an athlete (redirected to:', url, ') - skipping athlete-specific test');
    return false;
  }
  return true;
}

test.describe('Athlete Dashboard - Week 1 UX Improvements', () => {
  test.beforeEach(async ({ page }) => {
    // Login as athlete user (may be admin in CI)
    await loginAsAthlete(page);
  });

  test.describe('AthleteHomeHero Component', () => {
    test('should display welcome message with athlete first name', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const welcomeMessage = page.locator('[data-testid="welcome-message"]');
      await expect(welcomeMessage).toBeVisible();
      await expect(welcomeMessage).toContainText('Welcome back');
    });

    test('should display measurement streak for current month', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const streakTracker = page.locator('[data-testid="streak-tracker"]');
      await expect(streakTracker).toBeVisible();
      // The streak tracker shows "X measurements this month 🔥"
      await expect(streakTracker).toContainText(/\d+ measurements? this month/);
      await expect(streakTracker).toContainText('🔥');
    });

    test('should display last activity date', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const lastActivity = page.locator('[data-testid="last-activity"]');
      await expect(lastActivity).toBeVisible();
      await expect(lastActivity).toContainText('Last measured:');
    });

    test('should have gradient hero background', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const hero = page.locator('[data-testid="athlete-home-hero"]');
      await expect(hero).toBeVisible();

      // Verify gradient styling is applied
      const bgClass = await hero.getAttribute('class');
      expect(bgClass).toContain('bg-gradient');
    });
  });

  test.describe('MetricProgressCard Component', () => {
    test('should display metric progress cards', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const metricCards = page.locator('[data-testid="metric-progress-card"]');
      test.skip((await metricCards.count()) === 0, NO_VERIFIED_DATA);
      await expect(metricCards.first()).toBeVisible();
    });

    test('should show current value and PR for metrics', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const prValues = page.locator('[data-testid="pr-value"]');
      test.skip((await prValues.count()) === 0, NO_VERIFIED_DATA);
      const firstPR = prValues.first();
      await expect(firstPR).toBeVisible();
      expect(await firstPR.textContent()).toMatch(/\d+\.?\d*/);
    });

    test('should show new PR badges for recent PRs', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const newPrBadges = page.locator('[data-testid="new-pr-badge"]');
      test.skip((await newPrBadges.count()) === 0, 'Seeded athlete has no PR in the last 7 days');
      await expect(newPrBadges.first()).toBeVisible();
      await expect(newPrBadges.first()).toContainText(/new pr/i);
    });

    test('should show trend badges with honest wording', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const trendBadges = page.locator('[data-testid="trend-badge"]');
      test.skip((await trendBadges.count()) === 0, 'Seeded athlete has no metric with two verified test days');
      await expect(trendBadges.first()).toBeVisible();
      for (const text of await trendBadges.allTextContents()) {
        expect(text).toMatch(/Better than last test|About the same|Lower than last test/);
        expect(text).not.toMatch(/declin|worse/i);
      }
    });

    test('should group metric cards by category, newest test first inside each group', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      // Wait for the first card: while the metric categories load the grid is flat and has no group wrapper yet
      await page.locator('[data-testid="metric-progress-card"]').first().waitFor({ state: 'visible' }).catch(() => undefined);
      await page.waitForLoadState('networkidle');

      // Groups in the main grid (not the collapsed "Older tests" section)
      const groups = page.locator('[data-testid^="metric-group-"]:not([data-testid="older-tests"] *)');
      test.skip((await groups.count()) === 0, 'Seeded athlete has no recently tested metrics');
      const ids = await groups.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('metric-group-', '')));
      // Same fixed group order as the reports
      const order = ['speed', 'agility', 'power', 'strength', 'endurance', 'flexibility', 'movement', 'sport_specific', 'recovery', 'body_composition', 'custom', 'other'];
      expect(ids).toEqual([...ids].sort((x, y) => order.indexOf(x) - order.indexOf(y)));

      for (let i = 0; i < ids.length; i++) {
        const days = await groups.nth(i).locator('[data-testid="metric-progress-card"]').evaluateAll(
          (els) => els.map((el) => el.getAttribute('data-last-test-date') ?? ''),
        );
        expect(days.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))).toBe(true);
        expect(days).toEqual([...days].sort().reverse());
      }
      // Headings only appear when there is more than one group
      if (ids.length > 1) await expect(page.locator('[data-testid^="metric-group-"] > h2').first()).toBeVisible();
    });
  });

  test.describe('Last session and 4-week recap', () => {
    test('should show the last session card above the metric cards', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const lastSession = page.locator('[data-testid="last-session-card"]');
      test.skip((await lastSession.count()) === 0, NO_VERIFIED_DATA);
      await expect(lastSession).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Last session' })).toBeVisible();
      await expect(page.locator('[data-testid="last-session-summary"]')).toContainText(/\d+ tests?\./);

      const firstMetricCard = page.locator('[data-testid="metric-progress-card"]').first();
      await expect(firstMetricCard).toBeVisible();
      const sessionBox = await lastSession.boundingBox();
      const cardBox = await firstMetricCard.boundingBox();
      expect(sessionBox!.y).toBeLessThan(cardBox!.y);
    });

    test('should show the 4-week recap', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);
      test.skip((await page.locator('[data-testid="metric-progress-card"]').count()) === 0, NO_VERIFIED_DATA);

      // The recap always renders on a dashboard with data: a summary or its empty state
      await expect(page.getByRole('heading', { name: 'Last 4 weeks' })).toBeVisible();
      await expect(
        page.locator('[data-testid="four-week-recap-summary"], [data-testid="four-week-recap-empty"]').first(),
      ).toBeVisible();
    });
  });

  test.describe('Standing and Set as goal', () => {
    test('Set as goal opens the goal wizard prefilled with the next tier', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      // Shown only at 14+, with a tier for a verified result and a next tier further away than the noise band.
      // Time (m:ss) metrics are skipped: their wizard input shows m:ss, not the raw target in seconds.
      const cards = page.locator('[data-testid="metric-progress-card"]').filter({ has: page.getByRole('link', { name: 'Set as goal' }) });
      let card: Locator | null = null;
      for (let i = 0; i < (await cards.count()); i++) {
        const current = (await cards.nth(i).getByTestId('current-value').textContent()) ?? '';
        if (!/^\d+:\d{2}/.test(current.trim())) { card = cards.nth(i); break; }
      }
      test.skip(card === null, 'No non-time metric with tier data and a reachable next tier for the seeded athlete');

      const goalLink = card!.getByRole('link', { name: 'Set as goal' });
      const href = await goalLink.getAttribute('href');
      const target = new URL(href!, BASE_URL).searchParams.get('target');
      await expect(card!.getByTestId('standing-line')).toContainText('Based on your best result');

      await goalLink.click();
      await expect(page).toHaveURL(/\/my-goals\?metric=.+&target=/);
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/step 3/i)).toBeVisible();
      await expect(dialog.getByLabel(/target value/i)).toHaveValue(target!);
    });
  });

  test.describe('WellnessStatusCard Component (Conditional)', () => {
    test('should show wellness card when wellness is enabled', async ({ page }) => {
      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      const wellnessCard = page.locator('[data-testid="wellness-status-card"]');
      test.skip(!(await wellnessCard.isVisible().catch(() => false)), 'Wellness is not enabled for this organization');
      await expect(page.getByRole('heading', { name: /Wellness Status/i })).toBeVisible();
    });
  });

  test.describe('Mobile Responsiveness', () => {
    test('should be mobile-responsive on small viewport', async ({ page }) => {
      // Set mobile viewport
      await page.setViewportSize({ width: 375, height: 667 });

      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      // Hero should still be visible
      await expect(page.locator('[data-testid="athlete-home-hero"]')).toBeVisible();

      // Content should be accessible on mobile
      const hero = page.locator('[data-testid="athlete-home-hero"]');
      const box = await hero.boundingBox();
      expect(box).not.toBeNull();

      // Hero should fit within mobile viewport width
      expect(box!.width).toBeLessThanOrEqual(375);
    });

    test('should be readable on tablet viewport', async ({ page }) => {
      // Set tablet viewport
      await page.setViewportSize({ width: 768, height: 1024 });

      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      // All main components should be visible and readable
      await expect(page.locator('[data-testid="athlete-home-hero"]')).toBeVisible();
    });
  });

  test.describe('Console Errors', () => {
    test('should not have console errors on page load', async ({ page }) => {
      const consoleErrors: string[] = [];

      // Known non-critical errors to ignore (e.g., push notifications when VAPID not configured)
      const ignoredErrorPatterns = [
        /push.*notification/i,
        /VAPID/i,
        /service.?worker/i,
        /Failed to fetch/i, // Network errors during optional feature checks
      ];

      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text();
          // Only track errors that aren't in the ignore list
          const shouldIgnore = ignoredErrorPatterns.some(pattern => pattern.test(text));
          if (!shouldIgnore) {
            consoleErrors.push(text);
          }
        }
      });

      test.skip(!(await navigateToAthleteDashboard(page)), NOT_ATHLETE);

      // Wait for components to render
      await page.waitForTimeout(2000);

      // Should have no unexpected console errors
      expect(consoleErrors.length).toBe(0);
    });
  });
});
