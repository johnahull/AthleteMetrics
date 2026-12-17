/**
 * Analytics-Specific Permission Helpers
 *
 * Coach-only analytics features (leaderboards, rankings, at-risk data) are decided by the caller's role in the
 * requested organization, never by the session role (the role in the caller's FIRST organization).
 *
 * @see packages/api/routes/analytics-routes.ts
 */

import { hasOrgRole, type PermissionResult, type UserForPermission } from './measurement-helpers';

async function coachIn(user: UserForPermission, organizationId: string, reason: string): Promise<PermissionResult> {
  return (await hasOrgRole(user, organizationId, 'coach')) ? { allowed: true } : { allowed: false, reason };
}

/** Coach / org admin of organizationId, or site admin. */
export function canAccessLeaderboard(user: UserForPermission, organizationId: string): Promise<PermissionResult> {
  return coachIn(user, organizationId, 'Access denied - athletes cannot view leaderboards');
}

/** Coach / org admin of organizationId, or site admin. */
export function canAccessMostImproved(user: UserForPermission, organizationId: string): Promise<PermissionResult> {
  return coachIn(user, organizationId, 'Access denied - athletes cannot view improvement rankings');
}

/** Coach / org admin of organizationId, or site admin. */
export function canAccessAtRiskData(user: UserForPermission, organizationId: string): Promise<PermissionResult> {
  return coachIn(user, organizationId, 'Access denied - athletes cannot view at-risk data');
}
