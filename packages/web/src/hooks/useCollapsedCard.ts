import { useEffect, useState } from 'react';

function readCollapsed(storageKey: string): boolean {
  try {
    return window.localStorage.getItem(storageKey) === 'collapsed';
  } catch {
    return false;
  }
}

/** A card's collapsed state, remembered per key in this browser; open by default and when storage is unavailable */
export function useCollapsedCard(storageKey: string): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setState] = useState(() => readCollapsed(storageKey));

  // Follow a toggle made in another tab, so a later toggle here does not overwrite the newer choice
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      // key null: the other tab cleared storage
      if (event.key === storageKey || event.key === null) setState(readCollapsed(storageKey));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [storageKey]);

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
