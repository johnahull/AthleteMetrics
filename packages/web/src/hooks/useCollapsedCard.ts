import { useState } from 'react';

/** A card's collapsed state, remembered per key in this browser; open by default and when storage is unavailable */
export function useCollapsedCard(storageKey: string): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setState] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) === 'collapsed';
    } catch {
      return false;
    }
  });

  const setCollapsed = (next: boolean) => {
    setState(next);
    try {
      if (next) window.localStorage.setItem(storageKey, 'collapsed');
      else window.localStorage.removeItem(storageKey);
    } catch {
      // Private mode or blocked storage: the choice lasts for this page only
    }
  };

  return [collapsed, setCollapsed];
}
