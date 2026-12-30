/**
 * Settings the Playwright configs share. Each config spreads these; this file is not run by itself.
 */
export const base = {
  testDir: './tests/e2e',
  // Scaffolding templates under tests/e2e/templates/ contain literal [entity]/[ENTITY]
  // placeholders and are meant to be copied, not executed. Exclude them so they
  // don't register as failing specs.
  testIgnore: '**/templates/**',
  use: {
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
} as const;

/** Shared by the configs that test a deployed environment (staging, testing) */
export const deployed = {
  ...base,
  // Run tests in parallel for faster execution
  fullyParallel: true,
  // 1 retry in CI for network flakiness; 0 locally to surface flaky tests early
  retries: process.env.CI ? 1 : 0,
  // One report PDF keeps the server busy for about 6 seconds, and the tests that run beside it wait
  expect: { timeout: 15 * 1000 },
  use: {
    ...base.use,
    trace: 'retain-on-failure',
    navigationTimeout: 30 * 1000,
    actionTimeout: 15 * 1000,
    viewport: { width: 1280, height: 720 },
    extraHTTPHeaders: {
      'Accept-Language': 'en-US,en;q=0.9',
    },
  },
  preserveOutput: 'failures-only',
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
} as const;
