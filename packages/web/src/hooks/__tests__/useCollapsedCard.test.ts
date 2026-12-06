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
});
