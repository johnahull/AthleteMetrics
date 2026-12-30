import { defineConfig, devices } from '@playwright/test';
import { deployed } from './playwright.base.config';

/**
 * Playwright Configuration for Testing Environment
 *
 * This configuration is optimized for E2E testing against the deployed testing environment.
 * It runs tests sequentially to avoid race conditions and captures screenshots/videos on failure.
 *
 * Environment Variables:
 * - TESTING_URL: Base URL of testing environment (default: https://athletemetrics-testing.up.railway.app)
 * - TESTING_USERNAME: Username for test account
 * - TESTING_PASSWORD: Password for test account
 * - TESTING_DATABASE_URL: PostgreSQL connection string for testing database (optional, for test data setup)
 */

export default defineConfig({
  ...deployed,

  // Maximum time one test can run for (120 seconds)
  // Set to 120s (2x staging's 60s) to handle testing environment's slower response times
  // due to cold starts and RBAC tests with multi-org switching
  timeout: 120 * 1000,

  workers: process.env.CI ? 2 : 4, // 2 workers in CI (resource-constrained), 4 locally

  // Reporter configuration
  reporter: [
    ['html', { outputFolder: 'playwright-report-testing' }],
    ['list'],
  ],

  // Shared settings for all projects
  use: {
    ...deployed.use,

    // Base URL from environment variable
    baseURL: process.env.TESTING_URL || 'https://athletemetrics-testing.up.railway.app',

    // User agent
    userAgent: 'AthleteMetrics-E2E-Tests/1.0 (Testing)',
  },

  // Configure projects for different browsers
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Reuse authentication state to avoid rate limiting
        // (same pattern as staging config)
        // Note: This file is created by global-setup.ts before tests run
        storageState: './playwright/.auth/user.json',
      },
    },

    // Uncomment to test on additional browsers:
    // {
    //   name: 'firefox',
    //   use: { ...devices['Desktop Firefox'] },
    // },
    // {
    //   name: 'webkit',
    //   use: { ...devices['Desktop Safari'] },
    // },

    // Mobile viewports
    // {
    //   name: 'Mobile Chrome',
    //   use: { ...devices['Pixel 5'] },
    // },
    // {
    //   name: 'Mobile Safari',
    //   use: { ...devices['iPhone 12'] },
    // },
  ],

  // Output folder for test artifacts
  outputDir: 'test-results-testing/',

  // Folder for screenshots
  snapshotDir: 'screenshots-testing/',

  // Web server configuration (not used for testing - testing server should already be running)
  // webServer: undefined,
});
