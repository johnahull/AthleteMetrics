/**
 * Sprint Force-Velocity Profile Routes
 *
 * Endpoints for discovering eligible sessions, generating F-V profiles
 * from existing measurements, and CRUD operations on stored profiles.
 */

import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { requireAuth } from "../middleware";
import { requireRole, requireOrgAccess } from "../permissions/middleware";
import { requireSprintFvEnabled, requireSprintFvSiteEnabled } from "../middleware/require-sprint-fv-enabled";
import { SprintFvService, SprintFvValidationError } from "../services/sprint-fv-service";
import { generateSprintFvProfileSchema, sprintFvProfileQuerySchema } from "../validation/sprint-fv-validation";
import { isSiteAdmin, type SessionUser } from "../utils/auth-helpers";
import { athleteOrgIds, hasOrgRole, isAthleteReader, readerOrgIds } from "../permissions/measurement-helpers";
import { RATE_LIMITS, RATE_LIMIT_WINDOW_MS } from "../constants/rate-limits";
import { db } from "../db";
import { organizations } from "@shared/schema";
import { and, eq, inArray } from "drizzle-orm";

const sprintFvService = new SprintFvService();

const standardLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.STANDARD,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const mutationLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.MUTATION,
  message: { message: "Too many modification attempts, please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

/**
 * Check if the requesting user can view profiles for a given athlete.
 * Athletes can view their own; coaches/admins can view athletes of an organization where they are coach / org admin
 * (the role there, never the session role or the primary organization).
 */
async function canViewAthleteProfiles(user: SessionUser, athleteUserId: string): Promise<boolean> {
  return user.id === athleteUserId || isAthleteReader(user, athleteUserId);
}

/** The organizations with Sprint F-V on, of the given ones (default: of all) */
async function fvOrgIds(candidates?: string[]): Promise<string[]> {
  const on = eq(organizations.sprintFvEnabled, true);
  const rows = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(candidates ? and(on, inArray(organizations.id, candidates)) : on);
  return rows.map((r) => r.id);
}

function refuseOrgDisabled(res: Response) {
  return res.status(403).json({
    message: "Sprint F-V profiling is disabled for this organization",
    featureDisabled: true,
    disabledBy: 'org_admin',
  });
}

/**
 * Which rows of this athlete the caller may see, by the row's organization (null = a row without one).
 * `ids` undefined = no limit (site admin: site switch only). `off` = F-V is off in every organization that counts.
 */
async function visibleRows(user: SessionUser, athleteUserId: string): Promise<{ ids?: Array<string | null>; off: boolean }> {
  if (isSiteAdmin(user)) return { off: false };
  const memberOf = await athleteOrgIds(athleteUserId);
  if (user.id === athleteUserId) {
    const on = await fvOrgIds();
    return { ids: [...on, null], off: memberOf.length > 0 && !memberOf.some((id) => on.includes(id)) };
  }
  const coached = [...(await readerOrgIds(user, memberOf))];
  const ids = coached.length > 0 ? await fvOrgIds(coached) : [];
  return { ids, off: coached.length > 0 && ids.length === 0 };
}

export function registerSprintFvRoutes(app: Express) {
  // GET /api/sprint-fv-profiles/eligible/:userId
  // List sessions eligible for F-V profile generation
  app.get(
    "/api/sprint-fv-profiles/eligible/:userId",
    requireAuth,
    requireSprintFvSiteEnabled,
    standardLimiter,
    async (req: Request, res: Response) => {
      try {
        const user = req.user as SessionUser;
        const { userId } = req.params;

        // The athlete themselves and site admins are filtered to their primary organization when they have one
        // (site admins without one: everything; athletes without one: personal rows and organizations with F-V on).
        // Anyone else reads the sessions of every organization of the athlete where they are coach / org admin and
        // F-V is on (not their primary one, where they may be an athlete), and none at all is a 403, never unfiltered.
        let orgFilter: Array<string | null> | undefined;
        if (user.primaryOrganizationId && (user.id === userId || isSiteAdmin(user))) {
          orgFilter = [user.primaryOrganizationId];
          if (!isSiteAdmin(user) && (await fvOrgIds([user.primaryOrganizationId])).length === 0) {
            return refuseOrgDisabled(res);
          }
        } else {
          if (!(await canViewAthleteProfiles(user, userId))) {
            return res.status(403).json({ message: "Not authorized to view this athlete's data" });
          }
          const visible = await visibleRows(user, userId);
          if (visible.off) return refuseOrgDisabled(res);
          orgFilter = visible.ids;
        }

        const dateFrom = req.query.dateFrom as string | undefined;
        const dateTo = req.query.dateTo as string | undefined;
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if ((dateFrom && !dateRegex.test(dateFrom)) || (dateTo && !dateRegex.test(dateTo))) {
          return res.status(400).json({ message: "Invalid date format. Use YYYY-MM-DD." });
        }

        const sessions = await sprintFvService.findEligibleSessions(
          userId,
          orgFilter,
          dateFrom,
          dateTo,
        );

        res.json({ sessions });
      } catch (error: any) {
        console.error("Error finding eligible sessions:", error);
        res.status(500).json({ message: "Failed to find eligible sessions" });
      }
    }
  );

  // POST /api/sprint-fv-profiles/generate
  // Generate a profile from existing measurements
  app.post(
    "/api/sprint-fv-profiles/generate",
    requireAuth,
    requireSprintFvSiteEnabled,
    mutationLimiter,
    async (req: Request, res: Response) => {
      try {
        const user = req.user as SessionUser;
        const parsed = generateSprintFvProfileSchema.parse(req.body);

        // Writer role where the measurements live, never the session role (the caller's FIRST organization): only
        // splits of the athlete's organizations where the caller is coach / org admin and F-V is on are used
        // (site admins: all)
        let organizationIds: string[] | undefined;
        if (!isSiteAdmin(user)) {
          const coached = [...(await readerOrgIds(user, await athleteOrgIds(parsed.userId)))];
          if (coached.length === 0) {
            return res.status(403).json({ message: "Not authorized to generate profiles for this athlete" });
          }
          organizationIds = await fvOrgIds(coached);
          if (organizationIds.length === 0) return refuseOrgDisabled(res);
        }

        const profile = await sprintFvService.generateProfile(
          parsed.userId,
          parsed.date,
          user.id,
          {
            organizationIds,
            eventId: parsed.eventId,
            bodyMassLbsOverride: parsed.bodyMassLbsOverride,
            notes: parsed.notes,
          },
        );

        res.status(201).json(profile);
      } catch (error: any) {
        if (error.name === 'ZodError') {
          return res.status(400).json({ message: "Validation error", errors: error.issues });
        }
        console.error("Error generating F-V profile:", error);
        const statusCode = error instanceof SprintFvValidationError ? error.statusCode : 500;
        res.status(statusCode).json({ message: error.message || "Failed to generate profile" });
      }
    }
  );

  // GET /api/sprint-fv-profiles/athlete/:userId
  // List profiles for an athlete (longitudinal view)
  app.get(
    "/api/sprint-fv-profiles/athlete/:userId",
    requireAuth,
    requireSprintFvSiteEnabled,
    standardLimiter,
    async (req: Request, res: Response) => {
      try {
        const user = req.user as SessionUser;
        const { userId } = req.params;

        if (!await canViewAthleteProfiles(user, userId)) {
          return res.status(403).json({ message: "Not authorized to view this athlete's profiles" });
        }

        const query = sprintFvProfileQuerySchema.parse(req.query);
        const visible = await visibleRows(user, userId);
        if (visible.off) return refuseOrgDisabled(res);
        const result = await sprintFvService.listByAthlete(userId, { ...query, organizationIds: visible.ids });
        res.json(result);
      } catch (error: any) {
        if (error.name === 'ZodError') {
          return res.status(400).json({ message: "Validation error", errors: error.issues });
        }
        console.error("Error listing athlete profiles:", error);
        res.status(500).json({ message: "Failed to list profiles" });
      }
    }
  );

  // GET /api/sprint-fv-profiles/eligible-summary/:orgId
  // Lightweight: which athletes in this org have eligible sprint sessions?
  app.get(
    "/api/sprint-fv-profiles/eligible-summary/:orgId",
    requireAuth,
    requireRole('coach'),
    requireOrgAccess(),
    requireSprintFvEnabled,
    standardLimiter,
    async (req: Request, res: Response) => {
      try {
        const { orgId } = req.params;
        const summary = await sprintFvService.getEligibleSummaryByOrg(orgId);
        res.json({ athletes: summary });
      } catch (error: any) {
        console.error("Error fetching eligible summary:", error);
        res.status(500).json({ message: "Failed to fetch eligible summary" });
      }
    }
  );

  // GET /api/sprint-fv-profiles/organization/:orgId
  // List all profiles in an organization
  app.get(
    "/api/sprint-fv-profiles/organization/:orgId",
    requireAuth,
    requireRole('coach'),
    requireOrgAccess(),
    requireSprintFvEnabled,
    standardLimiter,
    async (req: Request, res: Response) => {
      try {
        const { orgId } = req.params;
        const query = sprintFvProfileQuerySchema.parse(req.query);
        const result = await sprintFvService.listByOrganization(orgId, query);
        res.json(result);
      } catch (error: any) {
        if (error.name === 'ZodError') {
          return res.status(400).json({ message: "Validation error", errors: error.issues });
        }
        console.error("Error listing org profiles:", error);
        res.status(500).json({ message: "Failed to list profiles" });
      }
    }
  );

  // GET /api/sprint-fv-profiles/:id
  // Get a single profile with analysis
  app.get(
    "/api/sprint-fv-profiles/:id",
    requireAuth,
    requireSprintFvSiteEnabled,
    standardLimiter,
    async (req: Request, res: Response) => {
      try {
        const user = req.user as SessionUser;
        const profile = await sprintFvService.getById(req.params.id);

        if (!profile) {
          return res.status(404).json({ message: "Profile not found" });
        }

        if (!await canViewAthleteProfiles(user, profile.userId)) {
          return res.status(403).json({ message: "Not authorized to view this profile" });
        }

        const { ids } = await visibleRows(user, profile.userId);
        if (ids && !ids.includes(profile.organizationId)) {
          // Say "switched off" only to someone who may read rows of that organization
          if (profile.organizationId && (user.id === profile.userId || (await hasOrgRole(user, profile.organizationId, 'coach')))) {
            return refuseOrgDisabled(res);
          }
          return res.status(403).json({ message: "Not authorized to view this profile" });
        }

        res.json(profile);
      } catch (error: any) {
        console.error("Error fetching profile:", error);
        res.status(500).json({ message: "Failed to fetch profile" });
      }
    }
  );

  // DELETE /api/sprint-fv-profiles/:id
  app.delete(
    "/api/sprint-fv-profiles/:id",
    requireAuth,
    requireSprintFvSiteEnabled,
    mutationLimiter,
    async (req: Request, res: Response) => {
      try {
        const user = req.user as SessionUser;
        const profile = await sprintFvService.getById(req.params.id);
        // Missing and not permitted answer the same 404, so only permitted callers learn that a profile exists
        const notFound = () => res.status(404).json({ message: "Profile not found" });

        if (!profile) {
          return notFound();
        }

        // Only the submitter (still a coach in the profile's organization), an org_admin there, or a site admin can
        // delete. The role in the profile's organization, never the session role (the caller's FIRST organization).
        // A profile with no organization stays deletable by its submitter, as before.
        if (!isSiteAdmin(user)) {
          const allowed = profile.organizationId
            ? (await hasOrgRole(user, profile.organizationId, 'org_admin')) ||
              (profile.submittedBy === user.id && (await hasOrgRole(user, profile.organizationId, 'coach')))
            : profile.submittedBy === user.id;
          if (!allowed) {
            return notFound();
          }
          if (profile.organizationId && (await fvOrgIds([profile.organizationId])).length === 0) {
            return refuseOrgDisabled(res);
          }
        }

        await sprintFvService.delete(req.params.id);
        res.json({ message: "Profile deleted" });
      } catch (error: any) {
        console.error("Error deleting profile:", error);
        res.status(500).json({ message: "Failed to delete profile" });
      }
    }
  );
}
