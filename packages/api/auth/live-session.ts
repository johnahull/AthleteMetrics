import type { Request } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "@shared/schema";
import { isSiteAdmin } from "@shared/auth-utils";

const LIVE_SESSION_CACHE_KEY = 'liveSession';

/**
 * Re-check the signed-in user against the users row, once per request (req.cache). The session is a snapshot
 * taken at login: without this, a deactivated or deleted user, or one whose password changed after this session
 * signed in, keeps access until the session expires. Such a session gets false (and, unless only the password
 * is newer, is replaced by an empty session).
 *
 * The row checked is the user who signed in: the admin while impersonating. A session that claims site admin
 * (isSiteAdmin or role site_admin) for a user who no longer is one ends too: its role is stale as well. A promotion
 * is copied into the session. A session without authenticatedAt (created before it existed) is not checked
 * against passwordChangedAt. No session user (anonymous, legacy admin): true.
 */
export async function verifyLiveSession(req: Request): Promise<boolean> {
  const sessionUser = req.session?.user;
  if (!sessionUser) return true;
  if (req.cache?.has(LIVE_SESSION_CACHE_KEY)) return req.cache.get(LIVE_SESSION_CACHE_KEY) as boolean;

  const principal = req.session.originalUser ?? sessionUser;
  const [row] = await db.select({
    isActive: users.isActive,
    deletedAt: users.deletedAt,
    passwordChangedAt: users.passwordChangedAt,
    isSiteAdmin: users.isSiteAdmin,
  }).from(users).where(eq(users.id, principal.id)).limit(1);

  const authenticatedAt = req.session.authenticatedAt;
  const accountOk = !!row && row.isActive !== false && !row.deletedAt
    && (row.isSiteAdmin === true || !isSiteAdmin(principal));
  const passwordOk = !(authenticatedAt && row?.passwordChangedAt && row.passwordChangedAt.getTime() > authenticatedAt);
  const live = accountOk && passwordOk;

  if (live) {
    if (row.isSiteAdmin === true && principal.isSiteAdmin !== true) principal.isSiteAdmin = true;
  } else if (!accountOk) {
    // Replace the session with an empty one (the stored row is deleted); callers that go on as anonymous still
    // have a req.session. Only a newer password does not end it here: a parallel request of the session that
    // just changed the password must not destroy it (the other sessions' rows are already deleted).
    await new Promise<void>((resolve) => req.session.regenerate((err) => {
      if (err) console.error('verifyLiveSession: ending the session failed', err);
      resolve();
    }));
  }
  req.cache?.set(LIVE_SESSION_CACHE_KEY, live);
  return live;
}
