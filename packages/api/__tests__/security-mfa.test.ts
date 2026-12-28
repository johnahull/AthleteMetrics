import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../storage', () => ({ storage: {} }));

import { AuthSecurity } from '../auth/security';

// Fixture made with otplib 12: its secrets are 10 bytes, below the otplib 13 default minimum of 16.
const V12_SECRET = 'KVKFKRCPNZQUYMLX';
const V12_TOKEN = '226901'; // valid at Unix time 1700000000

describe('AuthSecurity MFA (TOTP)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it('accepts a token for a secret enrolled under otplib 12', () => {
    expect(AuthSecurity.verifyMFAToken(V12_SECRET, V12_TOKEN)).toBe(true);
  });

  it('rejects a wrong, expired or malformed token', () => {
    expect(AuthSecurity.verifyMFAToken(V12_SECRET, '000000')).toBe(false);
    expect(AuthSecurity.verifyMFAToken(V12_SECRET, 'abc')).toBe(false);
    vi.setSystemTime(1_700_000_060_000);
    expect(AuthSecurity.verifyMFAToken(V12_SECRET, V12_TOKEN)).toBe(false);
  });

  it('generates a base32 secret of at least 16 bytes', () => {
    expect(AuthSecurity.generateMFASecret()).toMatch(/^[A-Z2-7]{26,}$/);
  });
});
