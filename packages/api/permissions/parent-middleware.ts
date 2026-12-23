/**
 * Parent Access
 *
 * Parent rights come from an active parentAthleteLinks row that names the user (parentUserId) plus a verified email.
 * Both are read from the database on every call, so an ended link or a verification takes effect at once. The
 * session role is never looked at: one account can be a parent and also a coach or athlete.
 *
 * Design notes:
 * - Uses parentUserId FK (not parentEmail) so the session userId is the single
 *   source of truth. Email-only links (parentUserId IS NULL) do NOT grant access
 *   until the parent verifies that address or accepts a parent invitation.
 * - Site admins bypass requireParentAccess (full system access).
 * - Returns 403 (not 404) when link exists but is inactive to prevent enumeration.
 */

import type { Request, Response, NextFunction } from 'express';
import { eq, and, inArray, isNull } from 'drizzle-orm';
import { db } from '../db';
import { users } from '@shared/schema';
import { parentAthleteLinks } from '@shared/schema/tables/coppa';
import { isSiteAdmin } from '@shared/auth-utils';

export const EMAIL_VERIFICATION_REQUIRED = {
  message: 'Email verification required. Please verify your email before accessing child data.',
  code: 'email_verification_required',
};

/**
 * The first of athleteIds this user is the parent of, under the same rules as requireParentAccess; undefined
 * otherwise. For handlers that cannot use the middleware because the athlete comes from a row, not a route parameter.
 */
export async function linkedChildAmong(
  user: { id: string },
  athleteIds: string[],
): Promise<string | undefined> {
  if (athleteIds.length === 0) return undefined;
  const [link] = await db.select({ athleteUserId: parentAthleteLinks.athleteUserId })
    .from(parentAthleteLinks)
    .innerJoin(users, eq(users.id, parentAthleteLinks.parentUserId))
    .where(and(
      eq(parentAthleteLinks.parentUserId, user.id),
      inArray(parentAthleteLinks.athleteUserId, athleteIds),
      eq(parentAthleteLinks.isActive, true),
      eq(users.isEmailVerified, true),
      isNull(users.deletedAt),
    ))
    .limit(1);
  return link?.athleteUserId;
}

/** Every child this user is the parent of, under the same rules as linkedChildAmong */
export async function linkedChildren(user: { id: string }): Promise<string[]> {
  const links = await db.selectDistinct({ athleteUserId: parentAthleteLinks.athleteUserId })
    .from(parentAthleteLinks)
    .innerJoin(users, eq(users.id, parentAthleteLinks.parentUserId))
    .where(and(eq(parentAthleteLinks.parentUserId, user.id), eq(parentAthleteLinks.isActive, true), eq(users.isEmailVerified, true), isNull(users.deletedAt)));
  return links.map((link) => link.athleteUserId);
}

/**
 * Require an active parent-to-athlete link for the authenticated user.
 *
 * @param athleteIdParam - Express route parameter name that holds the athlete's
 *                         user ID (default: 'athleteId')
 *
 * @example
 * router.get('/children/:athleteId/profile',
 *   requireAuth,
 *   requireParentAccess(),
 *   handler
 * );
 *
 * router.get('/children/:id/measurements',
 *   requireAuth,
 *   requireParentAccess('id'),
 *   handler
 * );
 */
export function requireParentAccess(athleteIdParam = 'athleteId') {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = req.session?.user;

    if (!user?.id) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    // Site admins have full access
    if (isSiteAdmin(user)) {
      return next();
    }

    const athleteId = req.params[athleteIdParam];
    if (!athleteId) {
      return res.status(400).json({ message: 'Athlete ID is required' });
    }

    try {
      // One child can have several links to this user (one per parent address): any active one counts
      const links = await db.select({ isActive: parentAthleteLinks.isActive, emailVerified: users.isEmailVerified })
        .from(parentAthleteLinks)
        .innerJoin(users, eq(users.id, parentAthleteLinks.parentUserId))
        .where(and(
          eq(parentAthleteLinks.parentUserId, user.id),
          eq(parentAthleteLinks.athleteUserId, athleteId),
        ));

      if (links.length === 0) {
        return res.status(403).json({ message: 'Access denied: no parent link found for this athlete' });
      }

      // An account can be linked before its email is verified (an invitation that was not emailed)
      if (links.some((link) => link.isActive && link.emailVerified)) {
        return next();
      }

      return links.some((link) => link.isActive)
        ? res.status(403).json(EMAIL_VERIFICATION_REQUIRED)
        : res.status(403).json({ message: 'Access denied: parent link is inactive' });
    } catch (error) {
      console.error('[COPPA] Parent access middleware error:', error);
      return res.status(500).json({ message: 'Internal server error' });
    }
  };
}
