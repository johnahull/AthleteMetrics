import { describe, it, expect } from 'vitest';
import { initials } from '../initials';
import { urlBase64ToUint8Array } from '../url-base64';
import { formatEventDateRange } from '../date-utils';

describe('merged small helpers', () => {
  it('takes the first letter of each name', () => {
    expect(initials('ada', 'Lovelace')).toBe('aL');
    expect(initials('', 'Lovelace')).toBe('L');
  });

  it('decodes URL-safe base64 without padding', () => {
    expect(Array.from(urlBase64ToUint8Array('-_8'))).toEqual([251, 255]);
  });

  it('formats one-day and multi-day events', () => {
    const start = new Date(2026, 2, 1);
    expect(formatEventDateRange(start, null)).toBe('Sunday, March 1, 2026');
    expect(formatEventDateRange(start, new Date(2026, 2, 1))).toBe('Sunday, March 1, 2026');
    expect(formatEventDateRange(start, new Date(2026, 2, 3))).toBe('Mar 1 - Mar 3, 2026');
  });
});
