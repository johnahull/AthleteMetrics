/**
 * Organization management service
 */

import { z } from "zod";
import { BaseService } from "./base-service";
import { db } from "../db";
import { insertOrganizationSchema, insertUserSchema, updateOrganizationSchema } from "@shared/schema";
import type { Organization, InsertOrganization, InsertUser, UpdateOrganization, User, UserOrganization } from "@shared/schema";
import { passwordSchema } from "@shared/password-validation";
import crypto from "crypto";
import { invitationsVisibleTo, toSafeUser, visibilityForRole } from "../lib/safe-user";
import { omitOrgAiTextUnless } from "./ai-style-example";
import { revokeAfterWrite } from "../lib/session-helpers";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { isMinorAge, isUnder13 } from "@shared/coppa-utils";

/** The only fields an org admin may set on a user they create; any other field in the request is dropped. */
const addOrganizationUserSchema = insertUserSchema
  .pick({ username: true, emails: true, firstName: true, lastName: true, birthDate: true })
  .extend({ password: passwordSchema, role: z.enum(["org_admin", "coach", "athlete"]).default("athlete") });

export interface OrganizationFilters {
  search?: string;
  isActive?: string;
}

interface UserOrganizationWithOrg extends UserOrganization {
  organization: Organization;
}

/**
 * Constant-time string comparison to prevent timing attacks in organization deletion
 *
 * SECURITY TRADEOFFS:
 * - toLowerCase() and trim() have variable execution time based on input content
 * - Achieving perfectly constant-time string normalization is extremely difficult
 * - However, timing attack risk is mitigated by multiple defense layers:
 *   1. Site admin only access (limited attack surface)
 *   2. Rate limiting (5 attempts per 15 minutes via composite IP+UserID keys)
 *   3. Comprehensive audit logging (all attempts recorded with IP/User-Agent)
 *   4. crypto.timingSafeEqual() on padded strings (constant-time comparison)
 *
 * ACCEPTED RISK: The normalization step may leak minimal timing information, but the
 * combination of access control, rate limiting, and audit logging makes practical
 * exploitation infeasible. The cost-benefit of attempting perfect constant-time
 * normalization (which may still have timing variations) is not justified.
 *
 * @param a - First string to compare (user-provided organization name)
 * @param b - Second string to compare (actual organization name)
 * @returns true if strings match (case-insensitive, trimmed), false otherwise
 */
function constantTimeCompare(a: string, b: string): boolean {
  // Normalize strings (trim whitespace, convert to lowercase)
  // NOTE: These operations have variable time, but risk is accepted (see JSDoc above)
  const normalizedA = a.trim().toLowerCase();
  const normalizedB = b.trim().toLowerCase();

  const maxLen = 255;
  const paddedA = normalizedA.padEnd(maxLen, '\0');
  const paddedB = normalizedB.padEnd(maxLen, '\0');

  const bufA = Buffer.from(paddedA);
  const bufB = Buffer.from(paddedB);

  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/**
 * Sanitize user input for audit logs to prevent log injection attacks
 * Removes control characters, ANSI escape sequences, and limits length
 */
function sanitizeForAuditLog(input: string, maxLength = 255): string {
  return input
    .trim()
    // Remove C0 control characters (0x00-0x1F) and delete character (0x7F)
    .replace(/[\x00-\x1F\x7F]/g, '')
    // Remove C1 control characters (0x80-0x9F)
    .replace(/[\x80-\x9F]/g, '')
    // Remove ANSI escape sequences (e.g., color codes)
    .replace(/\x1B\[[0-9;]*[A-Za-z]/g, '')
    // Remove newlines and tabs to prevent log injection (redundant but explicit)
    .replace(/[\n\r\t]/g, ' ')
    // Limit length
    .substring(0, maxLength);
}

export class OrganizationService extends BaseService {
  /**
   * Create a new organization (site admin only)
   */
  async createOrganization(
    orgData: InsertOrganization,
    requestingUserId: string
  ): Promise<Organization> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can create organizations");
      }

      // Validate input
      const validatedData = insertOrganizationSchema.parse(orgData);

      return await this.storage.createOrganization(validatedData);
    } catch (error) {
      console.error("OrganizationService.createOrganization:", error);
      throw error;
    }
  }

  /**
   * Update organization settings (site admin only)
   * Used for settings page to update basic info, feature flags, and status
   */
  async updateOrganization(
    organizationId: string,
    updates: UpdateOrganization,
    requestingUserId: string,
    context: { ipAddress?: string; userAgent?: string } = {}
  ): Promise<Organization> {
    try {
      // Verify permissions - only site admins can update organization settings
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can update organization settings");
      }

      // Verify organization exists
      const org = await this.storage.getOrganization(organizationId);
      if (!org) {
        throw new Error("Organization not found");
      }

      // Validate input with Zod schema
      // This includes validation for feature flag dependencies (allowCustomBenchmarks requires benchmarksEnabled)
      const validatedUpdates = updateOrganizationSchema.parse(updates);

      // Check name uniqueness if name is being updated
      if (validatedUpdates.name && validatedUpdates.name !== org.name) {
        const existingOrg = await this.storage.getOrganizationByName(validatedUpdates.name);
        if (existingOrg && existingOrg.id !== organizationId) {
          throw new Error("An organization with this name already exists");
        }
      }

      // SECURITY: Auto-disable aiEnabled when aiEnabledBySiteAdmin is set to false
      // This maintains the hierarchy: aiEnabled can only be true if aiEnabledBySiteAdmin is true
      if (validatedUpdates.aiEnabledBySiteAdmin === false && org.aiEnabled === true) {
        validatedUpdates.aiEnabled = false;
      }

      // Update organization in database
      const updatedOrg = await this.storage.updateOrganization(organizationId, validatedUpdates);

      // Sanitize all user inputs and organization data for audit log (prevent log injection)
      const sanitizedOrgName = sanitizeForAuditLog(org.name);
      const changesSummary: Record<string, any> = {};

      if (validatedUpdates.name && validatedUpdates.name !== org.name) {
        changesSummary.nameChanged = {
          from: sanitizedOrgName,
          to: sanitizeForAuditLog(validatedUpdates.name)
        };
      }
      if (validatedUpdates.description !== undefined && validatedUpdates.description !== org.description) {
        changesSummary.descriptionChanged = true;
      }
      if (validatedUpdates.location !== undefined && validatedUpdates.location !== org.location) {
        changesSummary.locationChanged = true;
      }
      if (validatedUpdates.isActive !== undefined && validatedUpdates.isActive !== org.isActive) {
        changesSummary.isActiveChanged = {
          from: org.isActive,
          to: validatedUpdates.isActive
        };
      }
      if (validatedUpdates.benchmarksEnabled !== undefined && validatedUpdates.benchmarksEnabled !== org.benchmarksEnabled) {
        changesSummary.benchmarksEnabledChanged = {
          from: org.benchmarksEnabled,
          to: validatedUpdates.benchmarksEnabled
        };
      }
      if (validatedUpdates.allowCustomBenchmarks !== undefined && validatedUpdates.allowCustomBenchmarks !== org.allowCustomBenchmarks) {
        changesSummary.allowCustomBenchmarksChanged = {
          from: org.allowCustomBenchmarks,
          to: validatedUpdates.allowCustomBenchmarks
        };
      }
      if (validatedUpdates.aiEnabledBySiteAdmin !== undefined && validatedUpdates.aiEnabledBySiteAdmin !== org.aiEnabledBySiteAdmin) {
        changesSummary.aiEnabledBySiteAdminChanged = {
          from: org.aiEnabledBySiteAdmin,
          to: validatedUpdates.aiEnabledBySiteAdmin
        };
      }
      if (validatedUpdates.aiEnabled !== undefined && validatedUpdates.aiEnabled !== org.aiEnabled) {
        changesSummary.aiEnabledChanged = {
          from: org.aiEnabled,
          to: validatedUpdates.aiEnabled
        };
      }
      if (validatedUpdates.customMetricsEnabled !== undefined && validatedUpdates.customMetricsEnabled !== org.customMetricsEnabled) {
        changesSummary.customMetricsEnabledChanged = {
          from: org.customMetricsEnabled,
          to: validatedUpdates.customMetricsEnabled
        };
      }

      // Create audit log with request context
      await this.storage.createAuditLog({
        userId: requestingUserId,
        action: 'organization_updated',
        resourceType: 'organization',
        resourceId: organizationId,
        details: JSON.stringify({
          organizationName: sanitizedOrgName,
          changes: changesSummary
        }),
        ipAddress: context.ipAddress || null,
        userAgent: context.userAgent || null,
      });

      // Create specific audit logs for AI flag changes
      if (validatedUpdates.aiEnabledBySiteAdmin !== undefined && validatedUpdates.aiEnabledBySiteAdmin !== org.aiEnabledBySiteAdmin) {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: validatedUpdates.aiEnabledBySiteAdmin ? 'org_ai_enabled_by_site_admin' : 'org_ai_disabled_by_site_admin',
          resourceType: 'organization',
          resourceId: organizationId,
          details: JSON.stringify({
            organizationName: sanitizedOrgName,
            previousValue: org.aiEnabledBySiteAdmin,
            newValue: validatedUpdates.aiEnabledBySiteAdmin
          }),
          ipAddress: context.ipAddress || null,
          userAgent: context.userAgent || null,
        });
      }

      return updatedOrg;
    } catch (error) {
      console.error("OrganizationService.updateOrganization:", error);
      throw error;
    }
  }

  /**
   * Get all organizations (site admin only)
   * Includes inactive organizations for site admins to manage deactivation/reactivation
   */
  async getAllOrganizations(requestingUserId: string): Promise<Organization[]> {
    try {
      console.log("🔍 getAllOrganizations called with userId:", requestingUserId);

      // Verify permissions
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      console.log("🔍 isSiteAdmin check result:", isSiteAdmin);

      if (!isSiteAdmin) {
        throw new Error("Unauthorized: Only site administrators can view all organizations");
      }

      // Site admins need to see inactive orgs for reactivation functionality
      const orgs = await this.storage.getOrganizations({ includeInactive: true });
      console.log("🔍 Found organizations:", orgs.length);
      return orgs;
    } catch (error) {
      console.error("❌ OrganizationService.getAllOrganizations ERROR:", error);
      return [];
    }
  }

  /**
   * Get organization by ID with access validation
   */
  async getOrganizationById(
    organizationId: string,
    requestingUserId: string
  ): Promise<Organization | null> {
    try {
      const organization = await this.storage.getOrganization(organizationId);
      if (!organization) return null;

      // Site admins can access any organization, with the admin-only style example (storage.getUserRole reports
      // membership roles only, never 'site_admin', so the flag is checked here)
      const requestingUser = await this.storage.getUser(requestingUserId);
      const isSiteAdmin = requestingUser?.isSiteAdmin === true;
      if (isSiteAdmin) {
        return organization;
      }

      // Check if user has access to this organization
      const hasAccess = await this.validateOrganizationAccess(requestingUserId, organizationId);
      if (!hasAccess) return null;
      const role = await this.storage.getUserRole(requestingUserId, organizationId);
      return omitOrgAiTextUnless(organization, isSiteAdmin || role === 'org_admin');
    } catch (error) {
      console.error("OrganizationService.getOrganizationById:", error);
      return null;
    }
  }

  /**
   * Get user's accessible organizations
   * Site admins get all organizations, regular users get only their assigned organizations
   * @param userId - User ID to get organizations for
   * @param cachedIsSiteAdmin - Optional cached site admin status to avoid DB query
   */
  async getAccessibleOrganizations(userId: string, cachedIsSiteAdmin?: boolean): Promise<Organization[]> {
    try {
      // Use cached value if provided, otherwise query database
      // This prevents N+1 queries when called multiple times with session data
      const userIsSiteAdmin = cachedIsSiteAdmin ?? await this.isSiteAdmin(userId);

      // Site admins can access all organizations (including inactive ones for management)
      if (userIsSiteAdmin) {
        return await this.storage.getOrganizations({ includeInactive: true });
      }

      // Regular users get only their assigned organizations
      // Extract the organization object from the nested structure
      const userOrgs = await this.storage.getUserOrganizations(userId);
      return userOrgs.map((userOrg: UserOrganizationWithOrg) => userOrg.organization);
    } catch (error) {
      console.error("OrganizationService.getAccessibleOrganizations:", error);
      return [];
    }
  }

  /**
   * Get organization profile with users
   */
  async getOrganizationProfile(
    organizationId: string, 
    requestingUserId: string
  ): Promise<any> {
    try {
      // Validate access
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      const hasAccess = await this.validateOrganizationAccess(requestingUserId, organizationId, isSiteAdmin);
      if (!hasAccess) {
        throw new Error("Unauthorized: Access denied to this organization");
      }

      const organization = await this.storage.getOrganization(organizationId);
      if (!organization) {
        throw new Error("Organization not found");
      }

      // The caller's role in THIS organization decides how much of each member they see and which
      // invitations (and their bearer tokens) they get. Membership of any role passes the access check above.
      const memberships = await this.storage.getUserOrganizations(requestingUserId);
      const roleInOrg = memberships.find(m => m.organizationId === organizationId)?.role;
      const visibility = visibilityForRole(roleInOrg, isSiteAdmin);

      // Get organization users and invitations
      const users = (await this.storage.getOrganizationUsers(organizationId))
        .map(u => ({ ...u, user: toSafeUser(u.user, visibility) }));
      const invitations = invitationsVisibleTo(
        await this.storage.getOrganizationInvitations(organizationId),
        roleInOrg,
        isSiteAdmin,
      );

      // Categorize users into coaches (org_admin/coach) and athletes
      const coaches = users.filter(u => u.role === 'org_admin' || u.role === 'coach');
      const athletes = users.filter(u => u.role === 'athlete');

      return {
        organization: omitOrgAiTextUnless(organization, isSiteAdmin || roleInOrg === 'org_admin'),
        coaches,
        athletes,
        invitations
      };
    } catch (error) {
      console.error("OrganizationService.getOrganizationProfile:", error);
      throw error;
    }
  }

  /**
   * Remove user from organization
   */
  async removeUserFromOrganization(
    organizationId: string,
    userId: string,
    requestingUserId: string
  ): Promise<void> {
    try {
      // Check if requesting user is site admin
      const requestingUser = await this.storage.getUser(requestingUserId);
      const isSiteAdmin = requestingUser?.isSiteAdmin === true;

      // Validate access
      const hasAccess = await this.validateOrganizationAccess(requestingUserId, organizationId, isSiteAdmin);
      if (!hasAccess) {
        throw new Error("Unauthorized: Access denied to this organization");
      }

      // Get target user's roles (reused below to avoid duplicate queries)
      const targetUserRoles = await this.storage.getUserRoles(userId, organizationId);
      const targetUserRole = targetUserRoles[0];

      // Check hierarchical permissions (unless site admin)
      if (!isSiteAdmin) {
        const requestingUserRoles = await this.storage.getUserRoles(requestingUserId, organizationId);
        const requestingUserRole = requestingUserRoles[0]; // Single role per user per organization
        const isOrgAdmin = requestingUserRole === "org_admin";
        const isCoach = requestingUserRole === "coach";

        // Must be at least a coach to delete users
        if (!isOrgAdmin && !isCoach) {
          throw new Error("Access denied. Only coaches and organization admins can delete users.");
        }

        // Coaches can only delete athletes
        if (isCoach && targetUserRole !== "athlete") {
          throw new Error("Access denied. Coaches can only delete athletes.");
        }

        // Org admins can delete athletes and coaches, but not other org admins
        if (isOrgAdmin && targetUserRole === "org_admin" && userId !== requestingUserId) {
          // This will be checked in the "last admin" logic below
        }
      }

      // If trying to delete an org admin, use transaction-based removal to prevent race conditions
      // The storage layer will atomically check admin count and perform deletion
      const isAdminRemoval = targetUserRole === "org_admin";
      // Their sessions carry this organization: sign them out first, so a failed revoke changes nothing, and
      // again after the write, for a session saved in between. An admin removal revokes inside its transaction,
      // after the last-admin check, so a refused removal signs nobody out.
      if (!isAdminRemoval) await this.storage.revokeAllUserSessions(userId);
      await this.storage.removeUserFromOrganization(userId, organizationId, isAdminRemoval, requestingUserId);
      await revokeAfterWrite(() => this.storage.revokeAllUserSessions(userId));
    } catch (error) {
      console.error("OrganizationService.removeUserFromOrganization:", error);
      throw error;
    }
  }

  /**
   * Add user to organization
   */
  async addUserToOrganization(
    organizationId: string,
    userData: unknown,
    requestingUserId: string
  ): Promise<User> {
    const startTime = Date.now();

    try {
      // Validate access
      const hasAccess = await this.validateOrganizationAccess(requestingUserId, organizationId);
      if (!hasAccess) {
        throw new Error("Unauthorized: Access denied to this organization");
      }

      const { role, ...newUser } = addOrganizationUserSchema.parse(userData);

      // Check if username already exists
      // Note: Using generic error to prevent username enumeration attacks
      const existingUser = await this.storage.getUserByUsername(newUser.username);
      if (existingUser) {
        throw new Error("Unable to create user. Please check your input and try again.");
      }

      if (newUser.birthDate && isUnder13(newUser.birthDate)) {
        // "Invalid" keeps the message visible through sanitizeError in production
        throw new Error("Invalid birth date: athletes under 13 need parental consent. Send an invitation instead.");
      }

      // One transaction: a failed membership must not leave a user without an organization.
      // Each user can only have one role per organization.
      const user = await db.transaction(async (tx) => {
        const created = await this.storage.createUser(
          { ...newUser, isMinor: newUser.birthDate ? isMinorAge(newUser.birthDate) : undefined } as InsertUser, tx);
        await this.storage.addUserToOrganization(created.id, organizationId, role, tx);
        return created;
      });

      return user;
    } catch (caught) {
      // A database error carries the query parameters, the password hash among them: never log or return it
      const error = caught instanceof DrizzleQueryError
        ? new Error("Unable to create user. Please check your input and try again.")
        : caught;
      console.error("OrganizationService.addUserToOrganization:", error);

      // Normalize timing to prevent username enumeration via timing analysis
      // Ensures all error responses take at least 100ms to mitigate timing attacks
      const elapsed = Date.now() - startTime;
      const minTime = 100;
      if (elapsed < minTime) {
        await new Promise(resolve => setTimeout(resolve, minTime - elapsed));
      }

      throw error;
    }
  }

  /**
   * Get organization profiles in batch (optimized to avoid N+1 queries)
   */
  async getOrganizationProfilesBatch(
    organizationIds: string[],
    requestingUserId: string
  ): Promise<Map<string, any>> {
    try {
      const profilesMap = new Map<string, any>();
      const BATCH_SIZE = 50; // Process 50 organizations at a time to prevent memory issues

      // Same rule as getOrganizationProfile: what each org's users and invitations look like depends on the
      // caller's role in that organization.
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      const memberships = await this.storage.getUserOrganizations(requestingUserId);
      const roleIn = (orgId: string) => memberships.find(m => m.organizationId === orgId)?.role;

      // Process organizations in batches to prevent memory issues with large numbers
      for (let i = 0; i < organizationIds.length; i += BATCH_SIZE) {
        const batch = organizationIds.slice(i, i + BATCH_SIZE);

        // Fetch all organizations in this batch in parallel
        const orgsPromise = Promise.all(
          batch.map(id => this.storage.getOrganization(id))
        );

        // Fetch all users for all organizations in this batch in parallel
        const usersPromise = Promise.all(
          batch.map(id => this.storage.getOrganizationUsers(id))
        );

        // Fetch all invitations for all organizations in this batch in parallel
        const invitationsPromise = Promise.all(
          batch.map(id => this.storage.getOrganizationInvitations(id))
        );

        const [orgs, usersArrays, invitationsArrays] = await Promise.all([
          orgsPromise,
          usersPromise,
          invitationsPromise
        ]);

        // Build the profiles map for this batch
        batch.forEach((orgId, index) => {
          const visibility = visibilityForRole(roleIn(orgId), isSiteAdmin);
          profilesMap.set(orgId, {
            organization: orgs[index] && omitOrgAiTextUnless(orgs[index], isSiteAdmin || roleIn(orgId) === 'org_admin'),
            users: (usersArrays[index] || []).map(u => ({ ...u, user: toSafeUser(u.user, visibility) })),
            invitations: invitationsVisibleTo(invitationsArrays[index] || [], roleIn(orgId), isSiteAdmin)
          });
        });
      }

      return profilesMap;
    } catch (error) {
      console.error("OrganizationService.getOrganizationProfilesBatch:", error);
      throw error;
    }
  }

  /**
   * Deactivate organization (soft delete - site admin only)
   */
  async deactivateOrganization(
    organizationId: string,
    requestingUserId: string,
    context: { ipAddress?: string; userAgent?: string } = {},
    exceptSid?: string
  ): Promise<void> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can deactivate organizations");
      }

      // Verify organization exists
      const org = await this.storage.getOrganization(organizationId);
      if (!org) {
        throw new Error("Organization not found");
      }

      // Check if already deactivated
      if (org.isActive === false) {
        throw new Error("Organization is already deactivated");
      }

      // Sign out every member first, so a failed revoke changes nothing, and again after the write for a session
      // saved in between; the acting admin's own session (exceptSid) stays
      const memberIds = (await this.storage.getOrganizationUsers(organizationId)).map((m) => m.userId);
      await this.storage.revokeSessionsForUsers(memberIds, { exceptSid });

      // Deactivate organization
      await this.storage.deactivateOrganization(organizationId);
      await revokeAfterWrite(() => this.storage.revokeSessionsForUsers(memberIds, { exceptSid }));

      // Sanitize organization name for audit log (prevent log injection)
      const sanitizedOrgName = sanitizeForAuditLog(org.name);

      // Create audit log with request context
      await this.storage.createAuditLog({
        userId: requestingUserId,
        action: 'organization_deactivated',
        resourceType: 'organization',
        resourceId: organizationId,
        details: JSON.stringify({ organizationName: sanitizedOrgName }),
        ipAddress: context.ipAddress || null,
        userAgent: context.userAgent || null,
      });
    } catch (error) {
      console.error("OrganizationService.deactivateOrganization:", error);
      throw error;
    }
  }

  /**
   * Reactivate organization (site admin only)
   */
  async reactivateOrganization(
    organizationId: string,
    requestingUserId: string,
    context: { ipAddress?: string; userAgent?: string } = {}
  ): Promise<void> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can reactivate organizations");
      }

      // Verify organization exists
      const org = await this.storage.getOrganization(organizationId);
      if (!org) {
        throw new Error("Organization not found");
      }

      // Check if already active
      if (org.isActive === true) {
        throw new Error("Organization is already active");
      }

      // Reactivate organization
      await this.storage.reactivateOrganization(organizationId);

      // Sanitize organization name for audit log (prevent log injection)
      const sanitizedOrgName = sanitizeForAuditLog(org.name);

      // Create audit log with request context
      await this.storage.createAuditLog({
        userId: requestingUserId,
        action: 'organization_reactivated',
        resourceType: 'organization',
        resourceId: organizationId,
        details: JSON.stringify({ organizationName: sanitizedOrgName }),
        ipAddress: context.ipAddress || null,
        userAgent: context.userAgent || null,
      });
    } catch (error) {
      console.error("OrganizationService.reactivateOrganization:", error);
      throw error;
    }
  }

  /**
   * Delete organization permanently (site admin only)
   * Only allowed if organization has no users, teams, or measurements
   */
  async deleteOrganization(
    organizationId: string,
    confirmationName: string,
    requestingUserId: string,
    context: { ipAddress?: string; userAgent?: string } = {}
  ): Promise<void> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can delete organizations");
      }

      // Verify organization exists
      const org = await this.storage.getOrganization(organizationId);
      if (!org) {
        throw new Error("Organization not found");
      }

      // Validate confirmation name type and length to prevent DoS
      if (!confirmationName || typeof confirmationName !== 'string') {
        throw new Error("Confirmation name is required");
      }

      if (confirmationName.length > 255) {
        throw new Error("Confirmation name too long");
      }

      // Verify confirmation name matches using constant-time comparison to prevent timing attacks
      if (!constantTimeCompare(confirmationName, org.name)) {
        throw new Error("Organization name confirmation does not match");
      }

      // Delete organization (transaction with race condition protection is handled in storage layer)
      await this.storage.deleteOrganization(organizationId);

      // Sanitize all user inputs and organization data for audit log (prevent log injection)
      const sanitizedOrgName = sanitizeForAuditLog(org.name);
      const sanitizedConfirmation = sanitizeForAuditLog(confirmationName);
      const sanitizedIpAddress = context.ipAddress ? sanitizeForAuditLog(context.ipAddress, 45) : null;
      const sanitizedUserAgent = context.userAgent ? sanitizeForAuditLog(context.userAgent, 500) : null;

      // Create audit log with request context
      await this.storage.createAuditLog({
        userId: requestingUserId,
        action: 'organization_deleted',
        resourceType: 'organization',
        resourceId: organizationId,
        details: JSON.stringify({
          organizationName: sanitizedOrgName,
          confirmationProvided: true,
          confirmationName: sanitizedConfirmation
        }),
        ipAddress: sanitizedIpAddress,
        userAgent: sanitizedUserAgent,
      });
    } catch (error) {
      console.error("OrganizationService.deleteOrganization:", error);
      throw error;
    }
  }

  /**
   * Get organization dependency counts (site admin only)
   */
  async getOrganizationDependencyCounts(
    organizationId: string,
    requestingUserId: string,
    context: { ipAddress?: string; userAgent?: string } = {}
  ): Promise<{ users: number; teams: number; measurements: number }> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can view dependency counts");
      }

      // Verify organization exists
      const org = await this.storage.getOrganization(organizationId);
      if (!org) {
        throw new Error("Organization not found");
      }

      const counts = await this.storage.getOrganizationDependencyCounts(organizationId);

      // Sanitize all user inputs and organization data for audit log (prevent log injection)
      const sanitizedOrgName = sanitizeForAuditLog(org.name);

      // Create audit log for security monitoring
      await this.storage.createAuditLog({
        userId: requestingUserId,
        action: 'organization_dependencies_viewed',
        resourceType: 'organization',
        resourceId: organizationId,
        details: JSON.stringify({
          organizationName: sanitizedOrgName,
          counts: {
            users: Number(counts.users),
            teams: Number(counts.teams),
            measurements: Number(counts.measurements)
          }
        }),
        ipAddress: context.ipAddress || null,
        userAgent: context.userAgent || null,
      });

      return counts;
    } catch (error) {
      console.error("OrganizationService.getOrganizationDependencyCounts:", error);
      throw error;
    }
  }
}