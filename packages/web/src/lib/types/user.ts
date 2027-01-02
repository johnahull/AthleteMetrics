/**
 * Enhanced user type definitions for analytics and application-wide use
 */

export interface BaseUser {
  id: string;
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  isSiteAdmin: boolean;
  emailVerified?: boolean;
  athleteId?: string;
  primaryOrganizationId?: string;
}

export interface UserOrganization {
  organizationId: string;
  organizationName: string;
  role: 'org_admin' | 'coach' | 'athlete' | 'parent' | 'guest';
  wellnessEnabled?: boolean;
  createdAt: string;
}

export interface EnhancedUser extends BaseUser {
  /**
   * @deprecated Never set: the API does not send it, so it is always undefined. Use
   * getOrgRole / anyOrgGrants (lib/org-roles) with useAuth().userOrganizations.
   * Kept only until DeviceImportButton stops reading it (fixed in PR #589); then delete.
   */
  currentOrganization?: {
    id: string;
    name: string;
    role: 'org_admin' | 'coach' | 'athlete';
  };
  // All user's organizations
  organizations?: UserOrganization[];
  // Backwards compatibility - primary role for the current context
  role?: 'site_admin' | 'org_admin' | 'coach' | 'athlete' | 'parent' | 'guest';
  // Fields the athlete must still provide (from /api/auth/me); non-empty means the profile gate is active
  missingProfileFields?: Array<'birthDate' | 'email'>;
  // Has an active parent link to a child, whatever the role is (from /api/auth/me)
  hasLinkedChildren?: boolean;
  // COPPA status for under-13 athletes
  coppaStatus?: 'not_applicable' | 'pending_consent' | 'consented' | 'consent_revoked' | 'needs_parent_email';
}

export interface ImpersonationStatus {
  isImpersonating: boolean;
  originalUser?: BaseUser;
  targetUser?: BaseUser;
  startTime?: string;
}

/** Parent pages are open to the parent role and to anyone with a linked child; the API checks the link itself. */
export const canUseParentPages = (user: Pick<EnhancedUser, 'role' | 'hasLinkedChildren'> | null | undefined): boolean => {
  return user?.role === 'parent' || user?.hasLinkedChildren === true;
};

// Type guards for role checking
export const isSiteAdmin = (user: BaseUser | null): boolean => {
  return user?.isSiteAdmin === true;
};
