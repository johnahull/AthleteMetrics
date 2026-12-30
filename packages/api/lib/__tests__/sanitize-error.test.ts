import { afterEach, describe, expect, it, vi } from 'vitest';
import { createErrorSanitizer } from '../sanitize-error';

describe('createErrorSanitizer', () => {
  const sanitize = createErrorSanitizer(['not found', /access denied/i]);
  afterEach(() => vi.unstubAllEnvs());

  it('sends only safe messages in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(sanitize(new Error('Metric not found'), 'Failed')).toBe('Metric not found');
    expect(sanitize(new Error('Metric NOT FOUND'), 'Failed')).toBe('Failed'); // strings are case-sensitive
    expect(sanitize(new Error('Access Denied'), 'Failed')).toBe('Access Denied');
    expect(sanitize(new Error('relation "users" does not exist'), 'Failed')).toBe('Failed');
  });

  it('sends the real message outside production, and the fallback for a non-Error', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(sanitize(new Error('relation "users" does not exist'), 'Failed')).toBe('relation "users" does not exist');
    expect(sanitize('boom', 'Failed')).toBe('Failed');
  });
});
