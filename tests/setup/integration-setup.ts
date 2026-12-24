/**
 * Setup file for integration tests
 * Configures test environment and database
 *
 * NOTE: Integration tests require a PostgreSQL database.
 * Set DATABASE_URL, SESSION_SECRET, ADMIN_USER, ADMIN_EMAIL, and ADMIN_PASSWORD
 * environment variables before running tests.
 */

import { findForbiddenPattern } from '../helpers/forbidden-db-url';

// Set test environment variables BEFORE any imports
// These will be overridden by actual env vars in CI/CD
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';  // MUST match benchmark-integration.test.ts

// The integration suite drives the API with supertest agents that do not fetch
// CSRF tokens. Disable CSRF for tests via the app's non-production bypass flag.
// This is ignored when NODE_ENV === 'production', so production stays protected.
process.env.DISABLE_CSRF = 'true';

// DATABASE_URL validation with production/staging protection
const dbUrl = process.env.DATABASE_URL || '';

// Block production and staging databases (patterns shared with the leak check, tests/helpers/forbidden-db-url.ts)

// Check if DATABASE_URL matches any forbidden pattern
const matchedPattern = findForbiddenPattern(dbUrl);

if (matchedPattern) {
  const sanitizedUrl = dbUrl.replace(/:[^:@]*@/, ':***@'); // Hide password
  console.error('\n' + '='.repeat(80));
  console.error('🚫 CRITICAL ERROR: Production/Staging Database Detected');
  console.error('='.repeat(80));
  console.error(`DATABASE_URL contains forbidden pattern: "${matchedPattern}"`);
  console.error(`URL: ${sanitizedUrl}`);
  console.error('\nIntegration tests MUST run against a local or dedicated test database.');
  console.error('To fix this:');
  console.error('  1. Create a local test database: createdb athletemetrics_test');
  console.error('  2. Set DATABASE_URL to: postgresql://localhost:5432/athletemetrics_test');
  console.error('  3. Or use .env.test file for test-specific configuration');
  console.error('='.repeat(80) + '\n');
  throw new Error(`Cannot run tests against ${matchedPattern} database`);
}

// Require DATABASE_URL to be set
if (!dbUrl) {
  throw new Error(
    'DATABASE_URL environment variable must be set for integration tests. ' +
    'Use a PostgreSQL database URL (e.g., postgresql://user:pass@localhost:5432/testdb)'
  );
}

// Warn if DATABASE_URL doesn't look like a test database
if (!dbUrl.includes('localhost') && !dbUrl.toLowerCase().includes('test')) {
  const sanitizedUrl = dbUrl.replace(/:[^:@]*@/, ':***@');
  console.warn('\n' + '='.repeat(80));
  console.warn('⚠️  WARNING: DATABASE_URL does not appear to be a test database');
  console.warn('='.repeat(80));
  console.warn(`URL: ${sanitizedUrl}`);
  console.warn('\nFor safety, DATABASE_URL should include "localhost" or "test".');
  console.warn('If this is intentional (e.g., Docker container), you can ignore this warning.');
  console.warn('='.repeat(80) + '\n');
}

// Log validated database (with hidden password)
const sanitizedUrl = dbUrl.replace(/:[^:@]*@/, ':***@');
console.log('✅ Integration test database validated:', sanitizedUrl);
console.log('   Environment:', process.env.NODE_ENV || 'test');

import { beforeAll, afterAll, vi } from 'vitest';
import { closeDatabase } from '../../packages/api/db.js';

// bcrypt cost is the point in production and only dead time here: at cost 14 every registerRoutes() spends most of a
// second checking the admin password. Run at most 4 rounds; callers still pass (and tests can assert) the real number.
// Only a numeric cost is capped: a salt string from genSalt() keeps its own cost.
// The default export is one shared object, so vi.spyOn(bcrypt, ...) in a test also sees production's dynamic import.
vi.mock('bcrypt', async (importOriginal) => {
  const { default: real } = await importOriginal<{ default: typeof import('bcrypt') }>();
  const cap = (rounds: string | number) => (typeof rounds === 'number' ? Math.min(rounds, 4) : rounds);
  const capped = {
    ...real,
    hash: (data: string | Buffer, rounds: string | number) => real.hash(data, cap(rounds)),
    hashSync: (data: string | Buffer, rounds: string | number) => real.hashSync(data, cap(rounds)),
  };
  return { ...capped, default: capped };
});

// Store original console methods
const originalConsoleLog = console.log;
const originalConsoleError = console.error;

beforeAll(async () => {
  // Suppress console logs during tests except for errors
  console.log = () => {}; // Suppress normal logs
  console.error = originalConsoleError; // Keep errors visible
});

afterAll(async () => {
  // Restore console methods
  console.log = originalConsoleLog;
  console.error = originalConsoleError;

  // Close database connection to prevent leaks
  try {
    await closeDatabase();
  } catch (error) {
    console.error('Error closing database connection:', error);
  }
});