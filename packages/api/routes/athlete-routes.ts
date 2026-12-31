/**
 * Athlete management routes
 *
 * MIDDLEWARE MIGRATION STATUS:
 * ✅ POST /api/athletes - Uses requireAthleteManagementPermission
 * ✅ PUT /api/athletes/:id - Uses requireAthleteAccessPermission
 * ✅ DELETE /api/athletes/:id - Uses requireAthleteAccessPermission
 * ⚠️  GET /api/athletes/:id - Has inline permission checks (legacy pattern)
 * ⚠️  GET /api/athletes - No specific permission middleware (requireAuth only)
 * ⚠️  GET /api/athletes/:id/active-teams - Has inline permission checks (legacy pattern)
 *
 * Future: Migrate GET routes to use middleware for consistency
 */

import type { Express } from "express";
import rateLimit from "express-rate-limit";
import { storage } from "../storage";
import { requireAuth, requireSiteAdmin } from "../middleware";
import { insertUserSchema, insertAthleteSchema } from "@shared/schema";
import {
  requireAthleteManagementPermission,
  requireAthleteAccessPermission,
  requireAthleteManagementAccess,
  getAthleteAuthority,
  managesWholeAccount,
  isClaimedAccount,
  type AthleteAuthority,
} from "../middleware/athlete-permissions";
import { getOrgRole } from "../permissions/index";
import { AthleteDeleteRefused, checkAthleteDelete } from "../services/athlete-delete-check";
import { toSafeUser } from "../lib/safe-user";
import { setUserActive } from "../lib/session-helpers";
import { athleteQuerySchema } from "../validation/athlete-validation";
import { ZodError } from "zod";
import { isSiteAdmin } from "../utils/auth-helpers";
import { globalAthleteService } from "../services/global-athlete-service";
import { getAuthorizationError, AUTH_ERRORS } from "../helpers/auth-errors";
import { hasOrganizationAccess, validateOrganizationAccess } from "../helpers/org-access";
import { getCachedUserOrganizations } from "../helpers/cached-org-access";
import { logAuthorizationFailure } from "../helpers/audit-logging";
import { MeasurementService } from "../services/measurement-service";
import { getApiRateLimit } from "../utils/rate-limit-utils";
import { dateStringSchema } from "@shared/date-utils";
import { isOwnBirthDateLocked, isUnderAgeOrUnknownDob, MINOR_AGE_THRESHOLD, OWN_BIRTH_DATE_LOCKED_MESSAGE } from "@shared/coppa-utils";
import { z } from "zod";
import { handleParentEmailUpdate, refuseOwnParentEmailChange } from "../services/parent-link-helper";
import { visibilityForRole, withoutPrivateMemberDetails } from "../lib/safe-user";
// Session types are loaded globally

// Rate limiting for athlete endpoints
const athleteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: getApiRateLimit(process.env.ATHLETE_RATE_LIMIT, 100), // Per IP per windowMs
  message: { message: "Too many athlete requests, please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

// Stricter rate limiting for delete operations
const athleteDeleteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10, // Limit each IP to 10 delete requests per windowMs (conservative for safety)
  message: { message: "Too many deletion attempts, please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

export function registerAthleteRoutes(app: Express) {
  // Create service instance once for all routes (avoid per-request instantiation)
  const measurementService = new MeasurementService();

  /**
   * Get recent athletes with measurements
   */
  app.get("/api/athletes/recent", athleteLimiter, requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const { organizationId, limit } = req.query;

      // Validate organizationId is provided
      if (!organizationId || typeof organizationId !== 'string') {
        return res.status(400).json({ message: "Organization ID is required" });
      }

      // Validate limit parameter
      let parsedLimit = 5; // Default
      if (limit) {
        parsedLimit = parseInt(limit as string, 10);
        if (isNaN(parsedLimit) || parsedLimit < 1) {
          return res.status(400).json({ message: "Limit must be a positive integer" });
        }
        if (parsedLimit > 100) {
          return res.status(400).json({ message: "Limit cannot exceed 100" });
        }
      }

      // SECURITY: Validate user has access to requested organization (with caching)
      const hasAccess = await hasOrganizationAccess(currentUser, organizationId, req);
      if (!hasAccess) {
        return res.status(403).json({
          message: getAuthorizationError(AUTH_ERRORS.ORG_ACCESS_DENIED)
        });
      }

      // Fetch recent athletes
      const athletes = await storage.getRecentAthletes({
        organizationId,
        limit: parsedLimit,
      });

      res.json({ athletes });
    } catch (error) {
      console.error("Get recent athletes error:", error);
      const message = error instanceof Error ? error.message : "Failed to fetch recent athletes";
      res.status(500).json({ message });
    }
  });

  /**
   * Get all athletes with optional filtering
   */
  app.get("/api/athletes", athleteLimiter, requireAuth, async (req, res) => {
    try {
      // Validate query parameters using Zod schema
      const validatedParams = athleteQuerySchema.parse(req.query);

      // Build filters from validated parameters
      const filters: Parameters<typeof storage.getAthletes>[0] = {};

      if (validatedParams.teamId) filters.teamId = validatedParams.teamId;
      if (validatedParams.search) filters.search = validatedParams.search;
      if (validatedParams.gender) filters.gender = validatedParams.gender;

      // For org admins and coaches, automatically filter by their organization unless they're a site admin
      const user = req.session.user;
      console.log('[GET /api/athletes] User:', {
        id: user?.id,
        username: user?.username,
        role: user?.role,
        isSiteAdmin: user?.isSiteAdmin,
        primaryOrganizationId: user?.primaryOrganizationId
      });

      // SECURITY: Validate organization access and get effective org ID (with caching)
      const orgAccessResult = await validateOrganizationAccess(user, validatedParams.organizationId, req);
      if (!orgAccessResult.allowed) {
        // Audit log: User attempted to access org they don't belong to
        logAuthorizationFailure(user?.id, 'read', 'athletes', {
          attemptedOrgId: validatedParams.organizationId,
          userOrgIds: orgAccessResult.userOrgs?.map(org => org.organizationId),
          ipAddress: req.ip ?? undefined,
          userAgent: req.get('user-agent'),
          route: req.path,
          method: req.method,
        });
        return res.status(403).json({
          message: getAuthorizationError(orgAccessResult.error!)
        });
      }

      // Set the organization filter to the effective org ID
      if (orgAccessResult.effectiveOrgId) {
        filters.organizationId = orgAccessResult.effectiveOrgId;
      }

      // A plain member (athlete, guest, parent) of the organization gets teammates' names, not their contact, age
      // or body details; staff of that organization and site admins keep them. Their own record stays complete.
      // Birth year filters are staff-only too: on a member's request they would reveal the hidden birth year.
      const viewerRole = orgAccessResult.userOrgs?.find(o => o.organizationId === orgAccessResult.effectiveOrgId)?.role;
      const viewerIsPlainMember = visibilityForRole(viewerRole, isSiteAdmin(user)) === "member";
      if (!viewerIsPlainMember) {
        if (validatedParams.birthYearFrom !== undefined) filters.birthYearFrom = validatedParams.birthYearFrom;
        if (validatedParams.birthYearTo !== undefined) filters.birthYearTo = validatedParams.birthYearTo;
        if (validatedParams.includeUnknownBirthYear !== undefined) filters.includeUnknownBirthYear = validatedParams.includeUnknownBirthYear;
      }

      console.log('[GET /api/athletes] Filters:', filters);

      const athletes = await storage.getAthletes(filters);

      console.log('[GET /api/athletes] Found', athletes.length, 'athletes');

      // Transform the data to match the frontend's expected format
      const transformedAthletes = athletes.map(athlete => ({
        id: athlete.id,
        name: `${athlete.firstName} ${athlete.lastName}`,
        fullName: `${athlete.firstName} ${athlete.lastName}`,
        firstName: athlete.firstName,
        lastName: athlete.lastName,
        teamName: athlete.teams && athlete.teams.length > 0 ? athlete.teams[0].name : undefined,
        teams: athlete.teams?.map(team => ({
          id: team.id,
          name: team.name,
          organization: team.organization
        })) || [],
        birthYear: athlete.birthYear,
        birthDate: athlete.birthDate,
        graduationYear: athlete.graduationYear,
        school: athlete.school,
        phoneNumbers: athlete.phoneNumbers,
        emails: athlete.emails,
        sports: athlete.sports,
        positions: athlete.positions,
        height: athlete.height,
        weight: athlete.weight,
        gender: athlete.gender,
        isActive: athlete.isActive,
      }));

      if (viewerIsPlainMember) {
        return res.json(transformedAthletes.map(a => (a.id === user?.id ? a : withoutPrivateMemberDetails(a))));
      }

      res.json(transformedAthletes);
    } catch (error) {
      console.error("Get athletes error:", error);
      if (error instanceof ZodError) {
        return res.status(400).json({
          message: "Invalid query parameters",
          errors: error.issues
        });
      }
      const message = error instanceof Error ? error.message : "Failed to fetch athletes";
      res.status(500).json({ message });
    }
  });

  /**
   * Get athlete by ID
   */
  app.get("/api/athletes/:id", athleteLimiter, requireAuth, async (req, res) => {
    try {
      const athleteId = req.params.id;
      const currentUser = req.session.user;

      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const athlete = await storage.getAthlete(athleteId);
      if (!athlete) {
        return res.status(404).json({ message: "Athlete not found" });
      }

      const userIsSiteAdmin = isSiteAdmin(currentUser);

      const isSelf = currentUser.id === athleteId || currentUser.athleteId === athleteId;

      // Anyone may view themselves; others need coach/org_admin in an organization shared with the athlete (the role in
      // THAT organization, not the session role, which comes from the first organization by name). Parents read their
      // linked children through /api/parent/children/:id, not this route.
      if (!isSelf && !userIsSiteAdmin) {
        // Coaches and org admins can only view athletes from their organization
        // Check if user has access to the same organization as the athlete
        const userOrgs = await getCachedUserOrganizations(req, currentUser.id);
        if (userOrgs.length === 0) {
          return res.status(403).json({ message: "Access denied - no organization access" });
        }

        // The athlete's organization memberships (team-derived organizations do not grant access)
        const athleteOrgs = await getCachedUserOrganizations(req, athleteId);
        const userOrgIds = userOrgs.map(org => org.organizationId);
        const athleteOrgIds = athleteOrgs.map(org => org.organizationId);

        const hasOrganizationAccess = athleteOrgIds.some(orgId => userOrgIds.includes(orgId));
        if (!hasOrganizationAccess) {
          // Audit log: User attempted to access athlete from different org
          logAuthorizationFailure(currentUser.id, 'read', 'athlete', {
            attemptedOrgId: athleteOrgIds[0], // First org of the athlete
            userOrgIds: userOrgIds,
            ipAddress: req.ip,
            userAgent: req.get('user-agent'),
            route: req.path,
            method: req.method,
          });
          return res.status(403).json({ message: "Access denied - athlete belongs to a different organization" });
        }

        const isStaffInSharedOrg = userOrgs.some(
          (org) => athleteOrgIds.includes(org.organizationId) && (org.role === "coach" || org.role === "org_admin")
        );
        if (!isStaffInSharedOrg) {
          return res.status(403).json({ message: "Access denied - only coaches and organization admins can view other members' profiles" });
        }
      }

      // Transform the data to match the frontend's expected format including teams
      const athleteTeams = await storage.getUserTeams(athleteId);
      const transformedAthlete = {
        id: athlete.id,
        name: `${athlete.firstName} ${athlete.lastName}`,
        fullName: `${athlete.firstName} ${athlete.lastName}`,
        firstName: athlete.firstName,
        lastName: athlete.lastName,
        teamName: athleteTeams.length > 0 ? athleteTeams[0].team.name : undefined,
        teams: athleteTeams.map(userTeam => ({
          id: userTeam.team.id,
          name: userTeam.team.name,
          organization: userTeam.team.organization
        })),
        birthYear: athlete.birthYear,
        birthDate: athlete.birthDate,
        graduationYear: athlete.graduationYear,
        school: athlete.school,
        phoneNumbers: athlete.phoneNumbers,
        sports: athlete.sports,
        positions: athlete.positions,
        height: athlete.height,
        weight: athlete.weight,
        gender: athlete.gender,
        emails: athlete.emails,
        parentEmail: athlete.parentEmail,
        isMinor: athlete.isMinor,
        coppaStatus: athlete.coppaStatus,
      };

      res.json(transformedAthlete);
    } catch (error) {
      console.error("Get athlete error:", error);
      const message = error instanceof Error ? error.message : "Failed to fetch athlete";
      res.status(500).json({ message });
    }
  });

  /**
   * Create athlete (org admins and coaches can create within their organization)
   */
  app.post("/api/athletes", athleteLimiter, requireAuth, requireAthleteManagementPermission, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Validate request body using Zod schema
      const validatedData = insertAthleteSchema.parse(req.body);

      // Get the user's organization context to assign the athlete
      const userOrgs = await getCachedUserOrganizations(req, currentUser.id);

      const userIsSiteAdmin = isSiteAdmin(currentUser);
      if (!userIsSiteAdmin && userOrgs.length === 0) {
        return res.status(403).json({ message: "No organization context found. Athletes must belong to an organization." });
      }

      // The athlete's organization: the one asked for, else the first team's, else (for a coach/org admin) the
      // first organization where the caller has that role. Teams and organization must be ones the caller manages.
      const teamOrgIds: string[] = [];
      for (const teamId of validatedData.teamIds ?? []) {
        const team = await storage.getTeam(teamId);
        if (!team) return res.status(400).json({ message: "Team not found" });
        teamOrgIds.push(team.organization.id);
      }
      const organizationId =
        validatedData.organizationId ??
        teamOrgIds[0] ??
        (userIsSiteAdmin
          ? userOrgs[0]?.organizationId
          : userOrgs.find((org) => org.role === "org_admin" || org.role === "coach")?.organizationId);
      if (!userIsSiteAdmin) {
        const role = await getOrgRole(currentUser, organizationId);
        if (role !== "org_admin" && role !== "coach") {
          return res.status(403).json({ message: "Organization admin or coach role required in the athlete's organization" });
        }
        if (teamOrgIds.some((orgId) => orgId !== organizationId)) {
          return res.status(403).json({ message: "Teams must belong to the athlete's organization" });
        }
      }

      // Create the athlete; storage adds the organization membership and the teams
      const athlete = await storage.createAthlete({ ...validatedData, organizationId } as typeof validatedData);

      // Auto-link athlete to global athlete identity if they have a real email
      if (athlete.emails?.[0]) {
        try {
          await globalAthleteService.linkAthleteByEmail(athlete.id, athlete.emails[0]);
        } catch (error) {
          // Don't fail the request - linking is a non-critical enhancement
          console.error(`[CREATE ATHLETE] Failed to auto-link athlete to global identity:`, error);
        }
      }

      const teams = (await storage.getAthleteTeams(athlete.id)).map((team) => ({
        id: team.id,
        name: team.name,
        organization: team.organization,
      }));
      res.status(201).json({ ...toSafeUser(athlete, "staff"), teams });
    } catch (error) {
      console.error("Create athlete error:", error);
      if (error instanceof Error && error.name === 'ZodError') {
        return res.status(400).json({ message: "Invalid input data", errors: error.message });
      }
      const message = error instanceof Error ? error.message : "Failed to create athlete";
      res.status(400).json({ message });
    }
  });

  /**
   * Update athlete (org admins and coaches can update athletes in their organization)
   */
  app.put("/api/athletes/:id", athleteLimiter, requireAuth, requireAthleteAccessPermission, async (req, res) => {
    try {
      const athleteId = req.params.id;

      // Validate request body using partial schema (for updates)
      const updateSchema = insertAthleteSchema.partial();
      const validatedData = updateSchema.parse(req.body);

      const currentUser = req.session.user!;
      const userIsSiteAdmin = currentUser.isSiteAdmin === true;
      const isSelf = currentUser.id === athleteId;
      // Also while a site admin impersonates someone else
      const isOwnRecord = isSelf || req.session.originalUser?.id === athleteId;
      let staffSetMinor: boolean | undefined;
      // Set by requireAthleteAccessPermission for everyone but site admins
      const authority = res.locals.athleteAuthority as AthleteAuthority | undefined;

      // Emails are the account's identity (password reset is sent to them), so a change by someone else is
      // account-level: never on a claimed account, and only with authority in every organization of the user.
      if (validatedData.emails !== undefined && !userIsSiteAdmin && !isSelf) {
        if (!authority?.target) return res.status(404).json({ message: "Athlete not found" });
        const normalize = (emails: readonly string[] | null | undefined) =>
          [...new Set((emails ?? []).map((e) => e.trim().toLowerCase()))].sort().join("\n");
        if (normalize(validatedData.emails) !== normalize(authority.target.emails)) {
          if (await isClaimedAccount(authority.target)) {
            return res.status(403).json({
              message: "Only the account owner or a site admin can change the email of an activated account",
            });
          }
          if (!managesWholeAccount(authority)) {
            return res.status(403).json({
              message: "This user also belongs to organizations you do not manage, so you cannot change their email",
            });
          }
        }
      }

      // The birth date drives age and COPPA handling in every organization, so changing it is account-level too.
      // Only an exact calendar day (YYYY-MM-DD, year 1900 or later) or "" (no date) is accepted, compared as that
      // exact string with the stored value. An unchanged value is removed from the update so it is never rewritten.
      if (validatedData.birthDate !== undefined) {
        const submitted = validatedData.birthDate === "" ? null : validatedData.birthDate;
        const parsed = submitted === null ? NaN : Date.parse(`${submitted}T00:00:00Z`);
        const isCalendarDay =
          submitted !== null &&
          /^\d{4}-\d{2}-\d{2}$/.test(submitted) &&
          Number(submitted.slice(0, 4)) >= 1900 &&
          !Number.isNaN(parsed) &&
          new Date(parsed).toISOString().slice(0, 10) === submitted;
        if (submitted !== null && !isCalendarDay) {
          return res.status(400).json({ message: "Birth date must be a calendar date in the form YYYY-MM-DD" });
        }
        const target = authority?.target ?? (await storage.getUser(athleteId));
        const stored = target?.birthDate ?? null;
        if (submitted === stored) {
          delete validatedData.birthDate;
          // Staff confirming the date also repairs a minor flag that does not match it
          if (submitted && !isOwnRecord && (userIsSiteAdmin || (authority && managesWholeAccount(authority)))) {
            staffSetMinor = isUnderAgeOrUnknownDob(submitted, MINOR_AGE_THRESHOLD);
          }
        } else {
          // Before any role check: a minor who is also a coach or site admin is refused too, also while impersonating
          if (isOwnRecord && target && isOwnBirthDateLocked(target, submitted)) {
            // "Under 0" is true only for a date that is not usable, here one in the future
            if (submitted && isUnderAgeOrUnknownDob(submitted, 0)) {
              return res.status(400).json({ message: "Birth date must be a calendar date in the form YYYY-MM-DD" });
            }
            return res.status(403).json({ message: OWN_BIRTH_DATE_LOCKED_MESSAGE });
          }
          // With evidence of a minor on file, an adult who removes their date could not enter it again
          if (isOwnRecord && target && !submitted && isOwnBirthDateLocked({ ...target, birthDate: null, birthYear: null }, stored)) {
            return res.status(403).json({
              message: "You cannot remove your birth date. Enter the correct date, or ask your coach, organization admin or support",
            });
          }
          if (!userIsSiteAdmin && !isSelf && !(authority && managesWholeAccount(authority))) {
            return res.status(403).json({
              message: "This user also belongs to organizations you do not manage, so you cannot change their birth date",
            });
          }
          // "" clears the date
          (validatedData as { birthDate?: string | null }).birthDate = submitted;
          // The minor flag follows a date entered by staff. Clearing an under-18 date sets it, since it is what locks
          // the next entry; clearing an adult one leaves it.
          if (!isOwnRecord) {
            const minor = isUnderAgeOrUnknownDob(submitted ?? stored, MINOR_AGE_THRESHOLD);
            if (submitted || minor) staffSetMinor = minor;
          }
        }
      }

      // Teams may only be set within organizations the caller manages for this user; teams elsewhere are kept.
      if (validatedData.teamIds !== undefined && !userIsSiteAdmin) {
        const managedOrgIds = authority?.managedOrgIds ?? [];
        for (const teamId of validatedData.teamIds) {
          const team = await storage.getTeam(teamId);
          if (!team || !managedOrgIds.includes(team.organization.id)) {
            return res.status(403).json({ message: "You can only assign teams of organizations you manage for this athlete" });
          }
        }
      }

      // Setting parentEmail creates a parentAthleteLinks row and emails that
      // address with the minor's name — restrict to org_admin/site_admin so a
      // coach can't redirect that link (and notification) to an arbitrary
      // address without admin approval. Checked BEFORE any write so a denied
      // coach can't get parentEmail persisted via the main update below.
      // Organization that authorizes and scopes the parent-email change. It is
      // captured here so the parentAthleteLinks row (created below) is attributed
      // to the org the requester actually administers, not an arbitrary
      // (alphabetically-first) org the athlete happens to also belong to.
      let parentLinkOrgId: string | null = null;
      if (validatedData.parentEmail !== undefined) {
        const refusal = isOwnRecord ? await refuseOwnParentEmailChange(athleteId, validatedData) : undefined;
        if (refusal) return res.status(refusal.status).json({ message: refusal.message });
        const athleteOrgs = await storage.getUserOrganizations(athleteId);
        if (currentUser.isSiteAdmin) {
          // A site admin has no requester-org context; fall back to the
          // athlete's first organization for the link scope.
          parentLinkOrgId = athleteOrgs[0]?.organizationId ?? null;
        } else {
          // Must be org_admin specifically in an org where the caller manages
          // this user (authority.managedOrgIds) — org_admin status in another
          // org, even one the user also belongs to, must not authorize this.
          const managedOrgIds = authority?.managedOrgIds ?? [];
          const userOrgs = await storage.getUserOrganizations(currentUser.id);
          const authorizingOrg = userOrgs.find(
            (org) => org.role === 'org_admin' && managedOrgIds.includes(org.organizationId)
          );
          if (authorizingOrg) {
            parentLinkOrgId = authorizingOrg.organizationId;
          } else {
            // The edit dialog always sends parentEmail (null when unset), so an
            // unchanged value is dropped instead of refusing the whole edit.
            const normalize = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();
            if (normalize(validatedData.parentEmail) !== normalize(authority?.target?.parentEmail)) {
              return res.status(403).json({
                message: "Organization admin or site admin role required to update parent email",
              });
            }
            delete validatedData.parentEmail;
          }
        }
      }

      const updatedAthlete = await storage.updateAthlete(
        athleteId,
        { ...validatedData, isMinor: staffSetMinor },
        userIsSiteAdmin ? undefined : { teamScopeOrgIds: authority?.managedOrgIds ?? [] },
      );

      // Handle parentEmail: persist to user record and create parentAthleteLinks
      // row for minor athletes if needed. This is done after the main update so
      // the athlete record (with birthDate) is always fresh.
      if (validatedData.parentEmail !== undefined) {
        // Fetch the latest athlete state to get birthDate (may have just been
        // updated above, or was already present from a previous request).
        const freshAthlete = await storage.getUser(athleteId);
        if (freshAthlete) {
          // Use the authorizing organization captured during the permission
          // check above, not an arbitrary org the athlete belongs to.
          await handleParentEmailUpdate(
            athleteId,
            validatedData.parentEmail,
            freshAthlete,
            parentLinkOrgId,
          );
        }
      }

      res.json(toSafeUser(updatedAthlete, isSelf ? "self" : "staff"));
    } catch (error) {
      console.error("Update athlete error:", error);
      if (error instanceof ZodError) {
        return res.status(400).json({ message: "Invalid input data", errors: error.message });
      }
      const message = error instanceof Error ? error.message : "Failed to update athlete";
      res.status(400).json({ message });
    }
  });

  /**
   * Toggle athlete active status (org admins and coaches within their organization)
   */
  app.patch("/api/athletes/:id/status", athleteLimiter, requireAuth, requireAthleteManagementAccess, async (req, res) => {
    try {
      const athleteId = req.params.id;
      const { isActive } = req.body;

      // Validate isActive is a boolean
      if (typeof isActive !== 'boolean') {
        return res.status(400).json({ message: "isActive must be a boolean" });
      }

      // Update user's active status
      const updatedUser = await setUserActive(athleteId, isActive);

      res.json({
        id: updatedUser.id,
        isActive: updatedUser.isActive,
        message: isActive ? "Athlete activated successfully" : "Athlete deactivated successfully"
      });
    } catch (error) {
      // A failed revocation carries the query and its parameters: log the code only
      console.error("Toggle athlete status error:", (error as { code?: string })?.code ?? "unknown");
      res.status(500).json({ message: "Failed to toggle athlete status" });
    }
  });

  /**
   * Delete athlete (org admins and coaches within their organization)
   */
  app.delete("/api/athletes/:id", athleteDeleteLimiter, requireAuth, requireAthleteManagementAccess, async (req, res) => {
    try {
      const athleteId = req.params.id;

      console.log('[DELETE ATHLETE] Starting deletion for athlete:', athleteId);
      await storage.deleteAthlete(athleteId, (tx) => checkAthleteDelete(tx, req.session.user!, athleteId));
      console.log('[DELETE ATHLETE] Successfully deleted athlete:', athleteId);
      res.json({ message: "Athlete deleted successfully" });
    } catch (error) {
      if (error instanceof AthleteDeleteRefused) return res.status(403).json({ message: error.message });
      console.error("[DELETE ATHLETE] Error:", error);
      console.error("[DELETE ATHLETE] Error stack:", error instanceof Error ? error.stack : 'No stack trace');
      const message = error instanceof Error ? error.message : "Failed to delete athlete";
      res.status(500).json({ message, error: String(error) });
    }
  });

  /**
   * Bulk delete athletes (org admins and coaches within their organization)
   */
  app.post("/api/athletes/bulk-delete", athleteDeleteLimiter, requireAuth, requireAthleteManagementPermission, async (req, res) => {
    try {
      const { athleteIds } = req.body;

      if (!Array.isArray(athleteIds) || athleteIds.length === 0) {
        return res.status(400).json({ message: "athleteIds must be a non-empty array" });
      }

      // Limit bulk operations to prevent DoS
      if (athleteIds.length > 100) {
        return res.status(400).json({ message: "Cannot delete more than 100 athletes at once" });
      }

      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const userIsSiteAdmin = isSiteAdmin(currentUser);
      let deletedCount = 0;
      let failedCount = 0;

      let needSiteAdmin = 0;

      const deleteAthleteAccount = (athleteId: string) =>
        storage.deleteAthlete(athleteId, (tx) => checkAthleteDelete(tx, currentUser, athleteId));

      // PERFORMANCE FIX: Batch permission checks upfront to avoid N+1 queries
      if (!userIsSiteAdmin) {
        // Deleting removes the whole account, so the caller must manage the user in every organization they belong
        // to (same rule as DELETE /api/athletes/:id).
        const athleteChecks = await Promise.all(
          athleteIds.map(async (athleteId) => {
            try {
              const hasAccess = managesWholeAccount(await getAthleteAuthority(currentUser, athleteId));
              return { athleteId, hasAccess };
            } catch (error) {
              console.error(`[BULK DELETE] Failed to check access for athlete ${athleteId}:`, error);
              return { athleteId, hasAccess: false };
            }
          })
        );

        // Filter to only athletes the user has access to
        const authorizedAthleteIds = athleteChecks
          .filter(check => check.hasAccess)
          .map(check => check.athleteId);

        // Track unauthorized attempts
        failedCount = athleteIds.length - authorizedAthleteIds.length;

        // Delete authorized athletes in parallel
        const deleteResults = await Promise.allSettled(
          authorizedAthleteIds.map(deleteAthleteAccount)
        );

        // Count successes and failures
        deleteResults.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            deletedCount++;
          } else {
            console.error(`[BULK DELETE] Failed to delete athlete ${authorizedAthleteIds[index]}:`, result.reason);
            failedCount++;
            if (result.reason instanceof AthleteDeleteRefused && result.reason.needsSiteAdmin) needSiteAdmin++;
          }
        });
      } else {
        // Site admin can delete all - process in parallel
        const deleteResults = await Promise.allSettled(
          athleteIds.map(deleteAthleteAccount)
        );

        deleteResults.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            deletedCount++;
          } else {
            console.error(`[BULK DELETE] Failed to delete athlete ${athleteIds[index]}:`, result.reason);
            failedCount++;
          }
        });
      }

      res.json({
        deleted: deletedCount,
        failed: failedCount,
        message: `${deletedCount} athlete(s) deleted successfully${failedCount > 0 ? `, ${failedCount} failed` : ''}${needSiteAdmin > 0 ? `. Only a site admin can delete ${needSiteAdmin} of them: they have records in an organization you do not manage` : ''}`
      });
    } catch (error) {
      console.error("[BULK DELETE] Error:", error);
      const message = error instanceof Error ? error.message : "Failed to bulk delete athletes";
      res.status(500).json({ message });
    }
  });

  /**
   * Bulk invite athletes (org admins and coaches within their organization)
   */
  app.post("/api/athletes/bulk-invite", athleteLimiter, requireAuth, requireAthleteManagementPermission, async (req, res) => {
    try {
      const { athleteIds, organizationId } = req.body;

      if (!Array.isArray(athleteIds) || athleteIds.length === 0) {
        return res.status(400).json({ message: "athleteIds must be a non-empty array" });
      }

      // Limit bulk operations to prevent DoS
      if (athleteIds.length > 100) {
        return res.status(400).json({ message: "Cannot invite more than 100 athletes at once" });
      }

      if (!organizationId) {
        return res.status(400).json({ message: "organizationId is required" });
      }

      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const userIsSiteAdmin = isSiteAdmin(currentUser);

      // Verify user has permission for the organization
      if (!userIsSiteAdmin) {
        const userOrgs = await getCachedUserOrganizations(req, currentUser.id);
        const roleInOrg = await getOrgRole(currentUser, organizationId);
        const hasOrgAccess = roleInOrg === "org_admin" || roleInOrg === "coach";

        if (!hasOrgAccess) {
          // Audit log: User attempted to invite athletes to different org
          logAuthorizationFailure(currentUser.id, 'invite', 'athletes', {
            attemptedOrgId: organizationId,
            userOrgIds: userOrgs.map(org => org.organizationId),
            ipAddress: req.ip,
            userAgent: req.get('user-agent'),
            route: req.path,
            method: req.method,
          });
          return res.status(403).json({ message: "You don't have permission to invite athletes to this organization" });
        }
      }

      let invitedCount = 0;
      let skippedCount = 0;

      // PERFORMANCE FIX: Batch fetch athletes and validate organization membership upfront
      // CRITICAL SECURITY FIX: Verify all athletes belong to the target organization
      const athleteData = await Promise.all(
        athleteIds.map(async (athleteId) => {
          try {
            const [athlete, athleteOrgs] = await Promise.all([
              storage.getAthlete(athleteId),
              getCachedUserOrganizations(req, athleteId),
            ]);

            if (!athlete) {
              return { athleteId, valid: false, reason: 'not_found' };
            }

            // Membership and authority come first, so no later reason says anything about a user outside the
            // caller's reach.
            const membership = athleteOrgs.find((org) => org.organizationId === organizationId);
            if (!membership) {
              console.warn(`[BULK INVITE] Athlete ${athleteId} does not belong to organization ${organizationId}`);
              return { athleteId, valid: false, reason: 'wrong_organization' };
            }
            if (!userIsSiteAdmin) {
              const authority = await getAthleteAuthority(currentUser, athleteId);
              if (!authority.managedOrgIds.includes(organizationId)) {
                return { athleteId, valid: false, reason: 'not_managed' };
              }
            }

            // Only athletes, and only accounts nobody has activated yet (an invitation for an activated account
            // would hand its login to whoever holds the email).
            if (membership.role !== 'athlete') {
              return { athleteId, valid: false, reason: 'not_athlete' };
            }

            // Skip if athlete has no email
            if (!athlete.emails || athlete.emails.length === 0) {
              return { athleteId, valid: false, reason: 'no_email' };
            }

            if (await isClaimedAccount(athlete)) {
              return { athleteId, valid: false, reason: 'already_activated' };
            }

            return { athleteId, valid: true, athlete };
          } catch (error) {
            console.error(`[BULK INVITE] Failed to fetch athlete ${athleteId}:`, error);
            return { athleteId, valid: false, reason: 'error' };
          }
        })
      );

      // Process invitations in parallel for valid athletes
      const invitationPromises = athleteData
        .filter(data => data.valid)
        .flatMap(data => {
          const athlete = data.athlete!;
          return athlete.emails!.map(email =>
            storage.createInvitation({
              email,
              firstName: athlete.firstName,
              lastName: athlete.lastName,
              role: "athlete",
              organizationId,
              teamIds: [],
              invitedBy: currentUser.id,
              playerId: data.athleteId,
              expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // Expires in 7 days
            }).catch(error => {
              console.error(`[BULK INVITE] Failed to create invitation for ${email}:`, error);
              return null;
            })
          );
        });

      const invitationResults = await Promise.allSettled(invitationPromises);
      invitedCount = invitationResults.filter(result => result.status === 'fulfilled' && result.value !== null).length;
      skippedCount = athleteData.filter(data => !data.valid).length +
                     invitationResults.filter(result => result.status === 'rejected' || result.value === null).length;

      res.json({
        invited: invitedCount,
        skipped: skippedCount,
        message: `${invitedCount} invitation(s) created${skippedCount > 0 ? `, ${skippedCount} skipped` : ''}`
      });
    } catch (error) {
      console.error("[BULK INVITE] Error:", error);
      const message = error instanceof Error ? error.message : "Failed to bulk invite athletes";
      res.status(500).json({ message });
    }
  });

  /**
   * Get athlete's active teams at a specific date
   */
  app.get("/api/athletes/:id/active-teams", athleteLimiter, requireAuth, async (req, res) => {
    try {
      const athleteId = req.params.id;
      const currentUser = req.session.user;

      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Validate date parameter
      const dateParam = req.query.date;
      if (!dateParam || typeof dateParam !== 'string') {
        return res.status(400).json({ message: "Date parameter is required" });
      }

      // Validate date format using Zod schema
      const dateValidation = dateStringSchema.safeParse(dateParam);
      if (!dateValidation.success) {
        return res.status(400).json({ message: "Date parameter is invalid. Expected format: YYYY-MM-DD" });
      }

      // Check if athlete exists
      const athlete = await storage.getAthlete(athleteId);
      if (!athlete) {
        return res.status(404).json({ message: "Athlete not found" });
      }

      const userIsSiteAdmin = isSiteAdmin(currentUser);

      // SECURITY: Verify user has access to the athlete's organization
      if (!userIsSiteAdmin) {
        // Get user's organizations
        const userOrgs = await getCachedUserOrganizations(req, currentUser.id);
        if (userOrgs.length === 0) {
          return res.status(403).json({ message: "Access denied - no organization access" });
        }

        // Get the athlete's organization assignments
        const athleteOrgs = await getCachedUserOrganizations(req, athleteId);
        const athleteTeams = await storage.getUserTeams(athleteId);

        // Athlete must belong to at least one organization OR have team assignments
        if (athleteOrgs.length === 0 && athleteTeams.length === 0) {
          return res.status(403).json({ message: "Access denied - athlete has no organization assignments" });
        }

        // Check if user has access to any of the athlete's organizations
        const userOrgIds = userOrgs.map(org => org.organizationId);
        const athleteOrgIds = athleteOrgs.map(org => org.organizationId);
        const athleteTeamOrgIds = athleteTeams.map(team => team.team.organizationId);

        // Combine both organization sources
        const allAthleteOrgIds = [...new Set([...athleteOrgIds, ...athleteTeamOrgIds])];

        const hasOrganizationAccess = allAthleteOrgIds.some(orgId => userOrgIds.includes(orgId));
        if (!hasOrganizationAccess) {
          // Audit log: User attempted to access athlete from different org
          logAuthorizationFailure(currentUser.id, 'read', 'athlete-active-teams', {
            attemptedOrgId: allAthleteOrgIds[0],
            userOrgIds: userOrgIds,
            ipAddress: req.ip,
            userAgent: req.get('user-agent'),
            route: req.path,
            method: req.method,
          });
          return res.status(403).json({ message: "Access denied - athlete belongs to a different organization" });
        }
      }

      // Convert date string to Date object
      const measurementDate = new Date(dateParam);

      // Get active teams using the MeasurementService (instance created at function scope)
      const activeTeams = await measurementService.getAthleteActiveTeamsAtDate(
        athleteId,
        measurementDate
      );

      // Filter to only teams in orgs the user has access to
      if (!userIsSiteAdmin) {
        const userOrgIds = (await getCachedUserOrganizations(req, currentUser.id))
          .map(org => org.organizationId);
        const filteredTeams = activeTeams.filter(t => userOrgIds.includes(t.organizationId));
        return res.json(filteredTeams);
      }

      res.json(activeTeams);
    } catch (error) {
      console.error("Get athlete active teams error:", error);
      const message = error instanceof Error ? error.message : "Failed to fetch athlete active teams";
      res.status(500).json({ message });
    }
  });
}