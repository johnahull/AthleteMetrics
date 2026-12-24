/**
 * The code of the last /join/CODE link opened on this device, kept while the visitor signs in with Google or
 * completes their profile. The device may be shared: never join with it before the organization has been shown.
 */

const STORAGE_KEY = 'pending-join-code';
const MAX_AGE_MS = 60 * 60 * 1000;

export function savePendingJoinCode(code: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, savedAt: Date.now() }));
  } catch {
    // Storage disabled or full: the user can open the link again
  }
}

export function getPendingJoinCode(): string | null {
  try {
    const { code, savedAt } = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    const age = Date.now() - savedAt;
    return age >= 0 && age < MAX_AGE_MS && /^[A-Za-z0-9]{4,20}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

export function clearPendingJoinCode(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage disabled: nothing was saved
  }
}
