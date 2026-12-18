/**
 * Unified Permission Module
 *
 * Single entry point for all permission-related functionality.
 * This module consolidates and replaces multiple competing permission systems.
 *
 * @example
 * import {
 *   requirePermission,
 *   requireRole,
 *   requireOrgAccess,
 *   requireResourceAccess,
 *   Role,
 *   Permission,
 * } from '../permissions';
 *
 * // Role in the row's organization, checked in the handler (requirePermission only sees the primary organization)
 * router.post('/teams', requireAuth, async (req, res) => {
 *   if (!(await hasOrgRole(req.session.user!, req.body.organizationId, 'coach'))) return res.status(403).json(...);
 * });
 *
 * // Role-based
 * router.get('/admin', requireAuth, requireRole('org_admin'), handler);
 *
 * // Organization access
 * router.get('/org/:orgId/data', requireAuth, requireOrgAccess(), handler);
 *
 * // Resource-action based
 * router.post('/teams', requireAuth, requireResourceAccess('team', 'create'), handler);
 */

// Types and constants
export {
  ROLE_HIERARCHY,
  PERMISSIONS,
  RESOURCE_PERMISSIONS,
} from './types';

export type { Role, Permission, Resource, Action } from './types';

// Middleware factories
export {
  requirePermission,
  requireRole,
  requireOrgAccess,
  requireResourceAccess,
} from './middleware';

export type { OrgAccessOptions } from './middleware';

// Helper functions
export {
  getRoleLevel,
  hasMinRoleLevel,
  hasPermission,
  canPerformAction,
  isSiteAdmin,
  isValidRole,
  canManageRole,
  getAssignableRoles,
  getRoleDisplayName,
} from './helpers';

// Measurement-specific permission helpers
export {
  canCreateMeasurementFor,
  canModifyMeasurement,
  canDeleteMeasurement,
  canVerifyMeasurement,
  canUseBatchEndpoint,
  canQueryCrossOrganization,
  getOrgRole,
  hasOrgRole,
  isAthleteReader,
  athleteOrgIds,
  readerOrgIds,
  isMeasurementWriterRole,
  writerOrgIds,
} from './measurement-helpers';

export type {
  PermissionResult,
  MeasurementForPermission,
  UserForPermission,
} from './measurement-helpers';

// Analytics-specific permission helpers
export {
  canAccessLeaderboard,
  canAccessMostImproved,
  canAccessAtRiskData,
} from './analytics-helpers';
