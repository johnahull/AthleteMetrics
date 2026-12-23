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
 *
 * While impersonating, the impersonated user's row is checked too: if that user was deactivated or deleted, the
 * next request replaces the whole session, so the admin must sign in again. checkImpersonatedUser: false (only
 * stop-impersonation) skips that check, which helps only when stop is the first request after the target died.
 */
export async function verifyLiveSession(
  req: Request,
  options: { checkImpersonatedUser?: boolean } = {},
): Promise<boolean> {
  const sessionUser = req.session?.user;
  if (!sessionUser) return true;
  const checkTarget = options.checkImpersonatedUser !== false;
  const cacheKey = checkTarget ? LIVE_SESSION_CACHE_KEY : `${LIVE_SESSION_CACHE_KEY}:adminOnly`;
  if (req.cache?.has(cacheKey)) return req.cache.get(cacheKey) as boolean;

  const principal = req.session.originalUser ?? sessionUser;
  const [row] = await db.select({
    isActive: users.isActive,
    deletedAt: users.deletedAt,
    passwordChangedAt: users.passwordChangedAt,
    isSiteAdmin: users.isSiteAdmin,
    isEmailVerified: users.isEmailVerified,
  }).from(users).where(eq(users.id, principal.id)).limit(1);

  let targetOk = true;
  let viewed: { isEmailVerified: boolean | null } | undefined = row; // the account the session acts as
  if (checkTarget && req.session.originalUser && sessionUser.id !== principal.id) {
    const [target] = await db.select({ isActive: users.isActive, deletedAt: users.deletedAt, isEmailVerified: users.isEmailVerified })
      .from(users).where(eq(users.id, sessionUser.id)).limit(1);
    targetOk = !!target && target.isActive !== false && !target.deletedAt;
    viewed = target;
  }

  const authenticatedAt = req.session.authenticatedAt;
  const accountOk = !!row && row.isActive !== false && !row.deletedAt
    && (row.isSiteAdmin === true || !isSiteAdmin(principal)) && targetOk;
  const passwordOk = !(authenticatedAt && row?.passwordChangedAt && row.passwordChangedAt.getTime() > authenticatedAt);
  const live = accountOk && passwordOk;

  if (live) {
    // Relies on express-session tracking this mutation of req.session.user (it saves a changed session)
    if (row.isSiteAdmin === true && principal.isSiteAdmin !== true) principal.isSiteAdmin = true;
    // Not the sign-in snapshot: changing the email ends the verification, redeeming the link restores it
    sessionUser.emailVerified = viewed?.isEmailVerified === true;
  } else if (!accountOk) {
    // Replace the session with an empty one (the stored row is deleted); callers that go on as anonymous still
    // have a req.session. Only a newer password does not end it here: a parallel request of the session that
    // just changed the password must not destroy it (the other sessions' rows are already deleted).
    await new Promise<void>((resolve) => req.session.regenerate((err) => {
      if (err) console.error('verifyLiveSession: ending the session failed', err);
      resolve();
    }));
  }
  req.cache?.set(cacheKey, live);
  return live;
}
