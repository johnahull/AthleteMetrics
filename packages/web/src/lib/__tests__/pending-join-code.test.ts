import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { savePendingJoinCode, getPendingJoinCode, clearPendingJoinCode } from '../pending-join-code';

const HOUR = 60 * 60 * 1000;

describe('pending join code', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('returns the saved code until it is cleared', () => {
    savePendingJoinCode('JOINBTA');
    expect(getPendingJoinCode()).toBe('JOINBTA');
    clearPendingJoinCode();
    expect(getPendingJoinCode()).toBeNull();
  });

  it('expires after an hour', () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    savePendingJoinCode('JOINBTA');
    clock.mockReturnValue(now + HOUR - 1);
    expect(getPendingJoinCode()).toBe('JOINBTA');
    clock.mockReturnValue(now + HOUR);
    expect(getPendingJoinCode()).toBeNull();
  });

  it.each(['not json', 'null', '{"code":"JOINBTA"}', '{"code":"../admin","savedAt":9999999999999}', '{"code":5,"savedAt":1}'])(
    'ignores a broken stored value: %s',
    (raw) => {
      savePendingJoinCode('JOINBTA');
      localStorage.setItem(localStorage.key(0)!, raw);
      expect(getPendingJoinCode()).toBeNull();
    },
  );

  it('does not throw when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    });
    savePendingJoinCode('JOINBTA');
    expect(getPendingJoinCode()).toBeNull();
    clearPendingJoinCode();
    vi.unstubAllGlobals();
  });
});
