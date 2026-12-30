import { defineConfig, devices } from '@playwright/test';
import { deployed } from './playwright.base.config';
import { readFileSync } from 'node:fs';

/**
 * Quarantine: tests listed in tests/e2e/quarantine.json (a spec file name, or "<spec file> › <describe> › <test>")
 * fail deterministically on the CI setup (one shared admin account, see issue #490) and are
 * excluded so the E2E job gates only on tests that pass. Run them with E2E_QUARANTINE=include.
 * Fix a test, then delete its line; never add new entries without an issue.
 */
const quarantined: string[] = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./tests/e2e/quarantine.json', import.meta.url), 'utf8'));
  } catch (error) {
    throw new Error(`Cannot load tests/e2e/quarantine.json (restore it with git checkout): ${error}`);
  }
})();
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Playwright greps "<project> <file> <describe...> <title>" joined by spaces.
const quarantineGrepInvert = quarantined.length
  ? new RegExp(`(^|\\s)(${quarantined.map((e) => escapeRegExp(e.split(' › ').join(' ')) + (e.includes(' › ') ? '' : '(\\s.*)?')).join('|')})$`)
  : undefined;

/**
 * Playwright Configuration for Staging Environment Testing
 *
 * This configuration is optimized for E2E testing against a deployed staging environment.
 * It runs tests sequentially to avoid race conditions and captures screenshots/videos on failure.
 *
 * Environment Variables:
 * - STAGING_URL: Base URL of staging environment (default: http://localhost:5000)
 * - STAGING_USERNAME: Username for test account
 * - STAGING_PASSWORD: Password for test account
 */

export default defineConfig({
  ...deployed,

  grepInvert: process.env.E2E_QUARANTINE === 'include' ? undefined : quarantineGrepInvert,

  // Maximum time one test can run for (60 seconds)
  timeout: 60 * 1000,

  // 4 by default; use E2E_WORKERS=1 or 2 against a deployed site: all workers share a few accounts and
  // the general API limiter (100 requests / 15 min per user) is spent within seconds.
  workers: Number(process.env.E2E_WORKERS) || 4,

  // Reporter configuration
  reporter: [
    ['html', { outputFolder: 'playwright-report' }],
    ['list'],
  ],

  // Shared settings for all projects
  use: {
    ...deployed.use,

    // Base URL from environment variable
    baseURL: process.env.STAGING_URL || 'http://localhost:5000',

    // User agent
    userAgent: 'AthleteMetrics-E2E-Tests/1.0',
  },

  // Configure projects for different browsers
  // CI: Only test chromium for speed (8-10 min vs 45 min with all browsers)
  // Local: Test full browser matrix including mobile viewports
  // Projects configuration
  // IMPORTANT: storageState must be set unconditionally here.
  // The existsSync check was causing auth failures because:
  // 1. Config loads BEFORE globalSetup runs
  // 2. File doesn't exist yet at config load time
  // 3. existsSync returns false, so storageState was never set
  // 4. globalSetup creates the file, but config was already evaluated
  // 5. Tests ran without auth state
  //
  // Playwright only reads storageState when creating browser contexts (AFTER globalSetup),
  // so it's safe to reference the file path even before it exists.
  projects: process.env.CI ? [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Reuse authentication state created by global-setup.ts
        storageState: process.env.E2E_AUTH_FILE || './playwright/.auth/user.json',
      },
    },
  ] : [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        storageState: process.env.E2E_AUTH_FILE || './playwright/.auth/user.json',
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
    {
      name: 'Mobile Chrome',
      use: {
        ...devices['Pixel 5'],
        storageState: process.env.E2E_AUTH_FILE || './playwright/.auth/user.json',
      },
    },
    {
      name: 'Mobile Safari',
      use: {
        ...devices['iPhone 12'],
        storageState: process.env.E2E_AUTH_FILE || './playwright/.auth/user.json',
      },
    },
  ],

  // Output folder for test artifacts
  outputDir: 'test-results/',

  // Folder for screenshots
  snapshotDir: 'screenshots/',

  // Web server configuration (not used for staging - staging server should already be running)
  // webServer: undefined,
});
