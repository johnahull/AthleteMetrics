/**
 * Who may manage an event. A session site admin always; otherwise the caller's role in the EVENT's
 * organization (never session.user.role). An event without an organization is site admin only.
 *
 * The role source is passed in: services use their injected storage.
 */
export type EventRole = 'site_admin' | 'org_admin' | 'coach';

interface EventUser {
  id: string;
  isSiteAdmin?: boolean;
}
type ManagedEvent = { organizationId?: string | null } | null | undefined;
interface RoleSource {
  getUserRoles(userId: string, organizationId: string): Promise<string[]>;
}

export async function getEventRole(user: EventUser, event: ManagedEvent, roleSource: RoleSource): Promise<EventRole | null> {
  if (user.isSiteAdmin === true) return 'site_admin';
  if (!event?.organizationId) return null;
  const roles = await roleSource.getUserRoles(user.id, event.organizationId);
  if (roles.includes('org_admin')) return 'org_admin';
  return roles.includes('coach') ? 'coach' : null;
}

export async function canManageEvent(
  user: EventUser,
  event: ManagedEvent,
  minRole: 'coach' | 'org_admin',
  roleSource: RoleSource,
): Promise<boolean> {
  const role = await getEventRole(user, event, roleSource);
  return role !== null && (minRole === 'coach' || role !== 'coach');
}
