import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useCollapsedCard } from '../useCollapsedCard';

const KEY = 'athletemetrics:card-collapsed:test';

describe('useCollapsedCard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('starts open when nothing is stored', () => {
    const { result } = renderHook(() => useCollapsedCard(KEY));
    expect(result.current[0]).toBe(false);
  });

  it('remembers a collapse per key across mounts', () => {
    const first = renderHook(() => useCollapsedCard(KEY));
    act(() => first.result.current[1](true));
    expect(first.result.current[0]).toBe(true);
    first.unmount();

    expect(renderHook(() => useCollapsedCard(KEY)).result.current[0]).toBe(true);
    expect(renderHook(() => useCollapsedCard(`${KEY}:other`)).result.current[0]).toBe(false);
  });

  it('remembers reopening', () => {
    window.localStorage.setItem(KEY, 'collapsed');
    const first = renderHook(() => useCollapsedCard(KEY));
    expect(first.result.current[0]).toBe(true);
    act(() => first.result.current[1](false));
    first.unmount();
    expect(renderHook(() => useCollapsedCard(KEY)).result.current[0]).toBe(false);
  });

  it('starts open and still toggles when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { result } = renderHook(() => useCollapsedCard(KEY));
    expect(result.current[0]).toBe(false);
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
  });

  describe('another tab', () => {
    // A storage event fires in the other tabs after the value is written, so write first, then dispatch
    const fromOtherTab = (key: string | null, value: string | null) => {
      if (key !== null) {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
      }
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
      });
    };

    it('follows a collapse and a reopen made in another tab, without writing storage again', () => {
      const { result } = renderHook(() => useCollapsedCard(KEY));
      fromOtherTab(KEY, 'collapsed');
      expect(result.current[0]).toBe(true);

      window.localStorage.removeItem(KEY);
      const writes = [vi.spyOn(window.localStorage, 'setItem'), vi.spyOn(window.localStorage, 'removeItem')];
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null }));
      });
      expect(result.current[0]).toBe(false);
      for (const write of writes) expect(write).not.toHaveBeenCalled();
    });

    it('treats an unknown value as open', () => {
      window.localStorage.setItem(KEY, 'collapsed');
      const { result } = renderHook(() => useCollapsedCard(KEY));
      fromOtherTab(KEY, 'garbage');
      expect(result.current[0]).toBe(false);
    });

    it('ignores other keys and reopens when storage is cleared', () => {
      window.localStorage.setItem(KEY, 'collapsed');
      const { result } = renderHook(() => useCollapsedCard(KEY));
      fromOtherTab(`${KEY}:other`, 'garbage');
      expect(result.current[0]).toBe(true);
      window.localStorage.clear();
      fromOtherTab(null, null);
      expect(result.current[0]).toBe(false);
    });

    it('removes its listener on unmount', () => {
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      const { unmount } = renderHook(() => useCollapsedCard(KEY));
      const handler = add.mock.calls.find(([type]) => type === 'storage')?.[1];
      expect(handler).toBeDefined();
      unmount();
      expect(remove).toHaveBeenCalledWith('storage', handler);
    });
  });
});
