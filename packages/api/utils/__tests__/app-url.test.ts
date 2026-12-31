import { describe, it, expect, afterEach, vi } from 'vitest';
import { appUrl } from '../url-utils';

afterEach(() => vi.unstubAllEnvs());

describe('appUrl', () => {
  it.each([
    ['https://a.test/', 'https://b.test', 'https://a.test'],
    ['', 'https://b.test', 'https://b.test'],
    ['', '/', 'https://athletemetrics.app'],
    ['', '', 'https://athletemetrics.app'],
  ])('APP_URL=%j BASE_URL=%j gives %s', (app, base, expected) => {
    vi.stubEnv('APP_URL', app);
    vi.stubEnv('BASE_URL', base);
    expect(appUrl()).toBe(expected);
  });
});

// The session and evaluation emails import it from the session email service
describe('appUrl of the session emails', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is absolute when BASE_URL is "/"', async () => {
    vi.stubEnv('DATABASE_URL', process.env.DATABASE_URL || 'postgresql://u:p@localhost:5432/unused');
    vi.stubEnv('APP_URL', '');
    vi.stubEnv('BASE_URL', '/');
    const emails = await import('../../services/session-email-service');
    expect(emails.appUrl()).toBe('https://athletemetrics.app');
  });
});
