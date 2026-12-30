import { describe, it, expect } from 'vitest';
import { isDisposableTestDb } from '../migrations/helpers/disposable-db';

describe('isDisposableTestDb', () => {
  const env = (url: string, extra: Record<string, string> = {}) => ({ NODE_ENV: 'test', DATABASE_URL: url, ...extra });

  it('accepts a local database and the CI one', () => {
    expect(isDisposableTestDb(env('postgresql://u@localhost:5432/db'))).toBe(true);
    expect(isDisposableTestDb(env('postgresql://u:p@127.0.0.1/db'))).toBe(true);
    expect(isDisposableTestDb(env('postgresql://u@postgres:5432/db', { CI: 'true' }))).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isDisposableTestDb(env('postgresql://u@db.internal/db'))).toBe(false);
    expect(isDisposableTestDb(env('postgresql://u@x.railway.app/db', { CI: 'true' }))).toBe(false);
    expect(isDisposableTestDb(env('postgresql://u@localhost/staging', { CI: 'true' }))).toBe(false);
    expect(isDisposableTestDb({ NODE_ENV: 'development', DATABASE_URL: 'postgresql://u@localhost/db' })).toBe(false);
    expect(isDisposableTestDb(env('', { CI: 'true' }))).toBe(false);
  });
});
