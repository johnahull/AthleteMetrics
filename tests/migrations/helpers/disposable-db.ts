/**
 * Guard for migration tests that run a migration's SQL (even in a rolled-back transaction): only under
 * NODE_ENV=test, against a localhost database or in CI, and never one that looks like production or staging.
 */
import { findForbiddenPattern } from '../../helpers/forbidden-db-url';

export function isDisposableTestDb(env: Record<string, string | undefined> = process.env): boolean {
  const url = env.DATABASE_URL || '';
  return env.NODE_ENV === 'test' && !!url && !findForbiddenPattern(url) && (/@(localhost|127\.0\.0\.1)[:/]/.test(url) || env.CI === 'true');
}
