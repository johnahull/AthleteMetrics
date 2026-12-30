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
