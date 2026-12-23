import { eq } from 'drizzle-orm';
import { isMinorAge } from '@shared/coppa-utils';
import { db } from '../db';
import { users, userOrganizations } from '@shared/schema';
import { storage } from '../storage';
import { getMissingProfileFields, type MissingProfileField } from './profile-completion';

export interface ProfileStatus {
  missing: MissingProfileField[];
  coppaStatus: string;
  /** False for minors and any non-'not_applicable' consent state: those are re-checked on every request. */
  cacheable: boolean;
}

/** Loads the user, org memberships and parent link fresh from the DB (never the session cache). */
export async function loadProfileStatus(userId: string): Promise<ProfileStatus | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return null;
  const [orgs, isParent] = await Promise.all([
    db.select({ role: userOrganizations.role }).from(userOrganizations).where(eq(userOrganizations.userId, userId)),
    storage.isParentAccount(userId),
  ]);
  let minorByDob = false;
  try { minorByDob = !!user.birthDate && isMinorAge(user.birthDate); } catch { /* unparseable: treat as minor below */ minorByDob = true; }
  return {
    missing: getMissingProfileFields(user, orgs, isParent),
    coppaStatus: user.coppaStatus,
    cacheable: !user.isMinor && !minorByDob && user.coppaStatus === 'not_applicable',
  };
}
