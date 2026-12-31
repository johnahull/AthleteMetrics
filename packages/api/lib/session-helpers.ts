import { db } from '../db';
import { storage } from '../storage';
import type { Request } from 'express';

/**
 * Regenerate the session to prevent session fixation on authentication.
 *
 * The pre-authentication CSRF secret is preserved across the regeneration so a
 * CSRF token the client fetched before logging in stays valid — otherwise the
 * first state-changing request after login would fail with "Invalid session"
 * until the client refetched a token.
 */
export async function regenerateSession(req: Request): Promise<void> {
  const csrfSecret = (req.session as any)?.csrfSecret;
  await new Promise<void>((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
  if (csrfSecret) {
    (req.session as any).csrfSecret = csrfSecret;
  }
  // Every caller signs a user in right after regenerating
  req.session.authenticatedAt = Date.now();
}

/**
 * Persist the session to the store before responding, so the Set-Cookie header
 * for the newly regenerated session is written before the response body. Without
 * this, express-session's lazy save can race with res.json()/res.redirect() and
 * the client's next request may be treated as unauthenticated.
 */
export async function saveSession(req: Request): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Delete every stored session of a user (storage.revokeAllUserSessions, which also matches sessions whose user_id
 * column is not synced yet). `executor` may be a transaction. Returns the number of sessions deleted.
 */
export async function deleteUserSessions(userId: string, executor: Pick<typeof db, 'delete'> = db): Promise<number> {
  return storage.revokeAllUserSessions(userId, { tx: executor });
}

/**
 * The second revoke after an access change is written (for a session saved between the first revoke and the
 * write). The change is already saved, so a failure is logged, not thrown: the request and its audit still finish.
 */
export async function revokeAfterWrite(revoke: () => Promise<unknown>): Promise<void> {
  try {
    await revoke();
  } catch (error) {
    console.error('SECURITY: post-write session revoke failed', error);
  }
}

/**
 * Activate or deactivate an account. Deactivating signs them out first, so a failed revoke changes nothing, and again
 * after the write (best-effort) for a session saved in between.
 */
export async function setUserActive(userId: string, isActive: boolean) {
  if (!isActive) await storage.revokeAllUserSessions(userId);
  const updated = await storage.updateUser(userId, { isActive });
  if (!isActive) await revokeAfterWrite(() => storage.revokeAllUserSessions(userId));
  return updated;
}
