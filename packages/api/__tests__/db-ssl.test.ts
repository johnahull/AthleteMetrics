import { afterEach, describe, expect, it, vi } from 'vitest';

const postgres = vi.hoisted(() => vi.fn());
const Pool = vi.hoisted(() => vi.fn());
vi.mock('postgres', () => ({ default: postgres }));
vi.mock('pg', () => ({ default: { Pool } }));
vi.mock('drizzle-orm/postgres-js', () => ({ drizzle: vi.fn() }));

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); vi.clearAllMocks(); });

describe('SSL of the two database clients in production', () => {
  it.each([
    ['postgresql://u:p@localhost:5432/app', false],
    ['postgresql://u:p@127.0.0.1:5432/app', false],
    ['postgresql://u:p@db.example.com/app', true],
    // The word somewhere else in the address does not make the server local
    ['postgresql://localhost:127.0.0.1@db.example.com/localhost', true],
    ['postgresql://u:p@localhost.example.com/app', true],
  ])('%s: %s', async (url, ssl) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_URL', url);
    vi.resetModules();
    await import('../db');
    expect(postgres.mock.calls[0][1].ssl).toBe(ssl ? 'require' : false);
    expect(Pool.mock.calls[0][0].ssl).toEqual(ssl ? { rejectUnauthorized: false } : undefined);
  });
});
