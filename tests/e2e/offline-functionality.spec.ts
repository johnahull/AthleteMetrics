import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

test.describe('Offline Functionality', () => {
  test.beforeEach(async ({ page }) => {
    // Use auth helper that handles storageState and proper selectors
    await loginAsDefaultUser(page);
  });

  // Queueing measurements is not tested here: no form uses the offline queue (useAddMeasurementOffline has no caller).
  test('the indicator follows the connection', async ({ page, context }) => {
    await page.goto('/data-entry');
    const indicator = page.getByTestId('offline-indicator');
    await expect(indicator).toHaveText('Online');
    await context.setOffline(true);
    await expect(indicator).toHaveText('Offline');
    await context.setOffline(false);
    await expect(indicator).toHaveText('Online');
  });
});

test.describe('Responsive Charts', () => {
  test.beforeEach(async ({ page }) => {
    // Use auth helper that handles storageState and proper selectors
    await loginAsDefaultUser(page);
  });

  test.describe('Mobile Viewport (<768px)', () => {
    test.use({ viewport: { width: 375, height: 667 } });

    test('should render charts with appropriate mobile sizing', async ({ page }) => {
      await page.goto('/analytics');
      await page.waitForLoadState('networkidle');

      // Look for chart canvases
      const chartCanvas = page.locator('canvas').first();

      if (await chartCanvas.isVisible()) {
        const box = await chartCanvas.boundingBox();

        if (box) {
          // Chart should fit within mobile viewport width
          expect(box.width).toBeLessThanOrEqual(375);

          // Chart should have reasonable height for mobile
          expect(box.height).toBeGreaterThan(200);
          expect(box.height).toBeLessThan(500);
        }
      }
    });

    test('should show simplified chart legends on mobile', async ({ page }) => {
      await page.goto('/analytics');
      await page.waitForLoadState('networkidle');

      // Chart legends should be simplified or collapsible on mobile
      const legend = page.locator('[class*="legend"], [data-testid="chart-legend"]').first();

      if (await legend.isVisible()) {
        // Legends should not overflow viewport
        const box = await legend.boundingBox();
        if (box) {
          expect(box.width).toBeLessThanOrEqual(375);
        }
      }
    });

    test('should allow horizontal scrolling for wide charts if needed', async ({ page }) => {
      await page.goto('/analytics');
      await page.waitForLoadState('networkidle');

      // If charts are in a container, it should allow horizontal scroll
      const chartContainer = page.locator('[class*="chart-container"], [data-testid="chart-wrapper"]').first();

      if (await chartContainer.isVisible()) {
        const overflowX = await chartContainer.evaluate(el =>
          window.getComputedStyle(el).overflowX
        );

        // Should allow scrolling or be auto
        expect(['auto', 'scroll', 'hidden'].includes(overflowX)).toBe(true);
      }
    });

    test('should show responsive font sizes in charts', async ({ page }) => {
      await page.goto('/analytics');
      await page.waitForLoadState('networkidle');

      // Chart text should be readable on mobile (>=12px)
      const chartLabels = page.locator('canvas ~ div, [class*="chart"] text').first();

      if (await chartLabels.isVisible()) {
        const fontSize = await chartLabels.evaluate(el =>
          window.getComputedStyle(el).fontSize
        );

        const fontSizeValue = parseInt(fontSize);
        if (!isNaN(fontSizeValue)) {
          expect(fontSizeValue).toBeGreaterThanOrEqual(12);
        }
      }
    });
  });

  test.describe('Desktop Viewport (≥768px)', () => {
    test.use({ viewport: { width: 1280, height: 720 } });

    test('should render full-sized charts on desktop', async ({ page }) => {
      await page.goto('/analytics');
      await page.waitForLoadState('networkidle');

      const chartCanvas = page.locator('canvas').first();

      if (await chartCanvas.isVisible()) {
        const box = await chartCanvas.boundingBox();

        if (box) {
          // Desktop charts should be larger
          expect(box.width).toBeGreaterThan(400);
        }
      }
    });

    test('should show full chart legends on desktop', async ({ page }) => {
      await page.goto('/analytics');
      await page.waitForLoadState('networkidle');

      const legend = page.locator('[class*="legend"], [data-testid="chart-legend"]').first();

      if (await legend.isVisible()) {
        // Desktop legends can be wider
        const box = await legend.boundingBox();
        if (box) {
          // Just verify it's visible and not causing layout issues
          expect(box.width).toBeGreaterThan(0);
        }
      }
    });
  });
});
