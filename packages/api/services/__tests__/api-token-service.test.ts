import { describe, it, expect } from 'vitest';
import { generateApiToken, parseBearerToken, API_TOKEN_PREFIX } from '../api-token-service';
import { hashToken } from '../../lib/token-hash';

describe('generateApiToken', () => {
  it('returns a prefixed 43-character secret, its hash and an 8-character display prefix', () => {
    const { token, tokenHash, tokenPrefix } = generateApiToken();
    expect(token).toMatch(/^am_pat_[A-Za-z0-9_-]{43}$/);
    expect(tokenHash).toBe(hashToken(token));
    expect(tokenPrefix).toBe(token.slice(0, 8));
    expect(tokenPrefix.startsWith(API_TOKEN_PREFIX)).toBe(true);
  });

  it('never repeats', () => {
    expect(generateApiToken().token).not.toBe(generateApiToken().token);
  });
});

describe('parseBearerToken', () => {
  const { token } = generateApiToken();

  it('takes a well-formed Bearer header', () => {
    expect(parseBearerToken(`Bearer ${token}`)).toBe(token);
  });

  it.each([
    undefined, '', 'Bearer', `Bearer ${token} extra`, `bearer ${token}`, `Basic ${token}`, token,
    'Bearer notapat_abcdefghijklmnopqrstuvwxyz', 'Bearer am_pat_short', `Bearer ${token}\n`,
  ])('refuses %j', (header) => {
    expect(parseBearerToken(header as string | undefined)).toBeNull();
  });
});
