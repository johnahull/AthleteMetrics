import type { Request } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "@shared/schema";
import { isSiteAdmin } from "@shared/auth-utils";

const LIVE_SESSION_CACHE_KEY = 'liveSession';

/**
 * Re-check the signed-in user against the users row, once per request (req.cache). The session is a snapshot
 * taken at login: without this, a deactivated or deleted user, or one whose password changed after this session
 * signed in, keeps access until the session expires. Such a session is destroyed and false is returned.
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
  const live = !!row && row.isActive !== false && !row.deletedAt
    && !(authenticatedAt && row.passwordChangedAt && row.passwordChangedAt.getTime() > authenticatedAt)
    && (row.isSiteAdmin === true || !isSiteAdmin(principal));

  if (live) {
    if (row.isSiteAdmin === true && principal.isSiteAdmin !== true) principal.isSiteAdmin = true;
  } else {
    await new Promise<void>((resolve) => req.session.destroy(() => resolve()));
  }
  req.cache?.set(LIVE_SESSION_CACHE_KEY, live);
  return live;
}
