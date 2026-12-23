/**
 * Pause, coach-set group, waiver marks and safety info of one athlete (AM-FEAT-038)
 *
 * SECURITY MODEL
 * - "Athlete" is any member of the organization: coaches and org admins train too, and the same rules apply to them.
 * - Every row belongs to one organization. The caller's rights come from their role in THAT organization (getOrgRole),
 *   an active parent link with a verified email, or being the athlete; never from session.user.role. Others get 404.
 * - Pause, group and waivers: coach / org admin of the organization, site admin. The family never sees them (C4).
 * - Nobody writes any of this about themself, whatever their role, unless they are an adult (isAdultOn).
 * - Phone numbers of linked parents: coach / org admin who is a member of the organization, nobody else.
 * - Safety info (emergency contact): coach / org admin who is a member of the organization, the linked
 *   parent, and the athlete, who may write it only as an adult. NOT a site admin without a role there (R3).
 * - Emergency contacts never go into a log, an email, AI, MCP or session_history. Drizzle errors contain the
 *   query parameters, so a failure here logs its code only. An edit is audited with who and when, never what.
 */

import type { Express, Response } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { areSessionsEnabled, requireSessionsEnabled } from "../middleware/require-sessions-enabled";
import { getPgErrorCode } from "../lib/pg-error";
import { hasOrgRole } from "../permissions/measurement-helpers";
import { isSiteAdmin } from "@shared/auth-utils";
import { organizations, parentAthleteLinks, users } from "@shared/schema";
import { isAdultOn, safetyInfoSchema, sessionStatusSchema, todayIn, waiverMarkSchema, type SessionAthleteView } from "@shared/session-athletes";
import {
  AthleteGoneError, ConsentRevokedError, DuplicateWaiverError, InvalidChangeError, StaleSafetyInfoError, getCoachView,
  getSafetyInfo, getSessionAthlete, isConsentRevoked, listClearance, markWaiver,
  saveSafetyInfo, updateSessionStatus, voidWaiver, type SessionAthlete,
} from "../services/session-athlete-service";

const NOT_FOUND = { message: "Not found" };
const uuid = z.string().uuid();
const updatedAtSchema = z.string().datetime().nullable();
const base = "/api/organizations/:organizationId/athletes/:athleteId";

const sessionsEnabled = requireSessionsEnabled((req) => uuid.safeParse(req.params.organizationId).data);

/** An active link that names the user, and a verified email; both read from the database on every request */
async function isLinkedParent(userId: string, athleteId: string): Promise<boolean> {
  const [link] = await db.select({ id: parentAthleteLinks.id })
    .from(parentAthleteLinks)
    .innerJoin(users, eq(users.id, parentAthleteLinks.parentUserId))
    .where(and(
      eq(parentAthleteLinks.parentUserId, userId),
      eq(parentAthleteLinks.athleteUserId, athleteId),
      eq(parentAthleteLinks.isActive, true),
      eq(users.isEmailVerified, true),
      isNull(users.deletedAt),
    ))
    .limit(1);
  return !!link;
}

async function rightsOver(athlete: SessionAthlete, user: { id: string; isSiteAdmin?: boolean; role?: string }) {
  // Without the site admin flag: the role this user holds as a member of the organization
  const staff = await hasOrgRole({ id: user.id }, athlete.organizationId, "coach");
  const coach = staff || isSiteAdmin(user);
  const editor = staff || (await isLinkedParent(user.id, athlete.id));
  const self = user.id === athlete.id;
  // A coach or admin can be a minor too: about themself they write nothing until they are known to be an adult. Without a
  // date of birth someone else sets their group.
  // Simplification: today in UTC, not in the organization's time zone, so an 18th birthday can start some hours off
  const mayWrite = !self || isAdultOn(athlete, todayIn("UTC"));
  return {
    coach,
    writeCoach: coach && mayWrite,
    staff,
    readSafety: editor || self,
    writeSafety: (editor || self) && mayWrite,
  };
}

/** The athlete in the URL when the caller has the right; otherwise answers 404 */
async function athleteFor(req: AuthenticatedRequest, res: Response, right: "writeCoach" | "writeSafety"): Promise<SessionAthlete | undefined> {
  const athleteId = uuid.safeParse(req.params.athleteId);
  const athlete = athleteId.success ? await getSessionAthlete(req.params.organizationId, athleteId.data) : undefined;
  if (athlete && (await rightsOver(athlete, req.session.user!))[right]) return athlete;
  res.status(404).json(NOT_FOUND);
  return undefined;
}

function sendError(res: Response, error: unknown, what: string) {
  if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0].message, errors: error.issues });
  if (error instanceof InvalidChangeError) return res.status(400).json({ message: error.message });
  if (error instanceof AthleteGoneError) return res.status(404).json(NOT_FOUND);
  if (error instanceof ConsentRevokedError) {
    return res.status(403).json({ message: "Parental consent was revoked or denied, so this information cannot be changed" });
  }
  if (error instanceof DuplicateWaiverError) return res.status(409).json({ code: "duplicate", message: "This waiver is already marked on file" });
  if (error instanceof StaleSafetyInfoError) {
    return res.status(409).json({ code: "stale", message: "Someone else changed this information. Close this window to see their changes, then make yours again." });
  }
  // Not the error itself: its message holds the query parameters (see the top of the file)
  console.error(`Session athlete error while ${what}:`, getPgErrorCode(error) ?? (error as Error)?.name);
  return res.status(500).json({ message: `An error occurred while ${what}` });
}

export function registerSessionAthleteRoutes(app: Express) {
  // Every organization with Sessions on where the viewer may see something about this athlete. requireSessionsEnabled
  // takes one organization, so each one is checked here.
  app.get("/api/athletes/:athleteId/session-info", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const athleteId = uuid.safeParse(req.params.athleteId);
      if (!athleteId.success) return res.status(404).json(NOT_FOUND);
      const user = req.session.user!;

      const views: SessionAthleteView[] = [];
      for (const organizationId of new Set((await storage.getUserOrganizations(athleteId.data)).map((o) => o.organizationId))) {
        const athlete = (await areSessionsEnabled(organizationId)) ? await getSessionAthlete(organizationId, athleteId.data) : undefined;
        if (!athlete) continue;
        const rights = await rightsOver(athlete, user);
        if (!rights.coach && !rights.readSafety) continue;
        const [organization] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, organizationId));
        const coach = rights.coach ? await getCoachView(athlete, rights.staff, rights.writeCoach) : null;
        if (!organization || coach === undefined) continue; // deleted, or Sessions turned off, since the checks above
        views.push({
          organizationId,
          organizationName: organization.name,
          coach,
          safety: rights.readSafety ? { ...(await getSafetyInfo(athlete)), canEdit: rights.writeSafety && !isConsentRevoked(athlete) } : null,
        });
      }
      if (views.length === 0) return res.status(404).json(NOT_FOUND);
      res.set("Cache-Control", "private, no-store").json({ organizations: views });
    } catch (error) {
      sendError(res, error, "loading the athlete's session information");
    }
  });

  app.get("/api/organizations/:organizationId/session-clearance", requireAuth, sessionsEnabled, async (req: AuthenticatedRequest, res) => {
    try {
      const { organizationId } = req.params;
      if (!(await hasOrgRole(req.session.user!, organizationId, "coach"))) return res.status(404).json(NOT_FOUND);
      res.json({ athletes: await listClearance(organizationId) });
    } catch (error) {
      sendError(res, error, "loading the athletes' status");
    }
  });

  app.patch(`${base}/session-status`, requireAuth, sessionsEnabled, async (req: AuthenticatedRequest, res) => {
    try {
      const athlete = await athleteFor(req, res, "writeCoach");
      if (!athlete) return;
      await updateSessionStatus(athlete, sessionStatusSchema.parse(req.body), req.session.user!.id);
      res.json({ success: true });
    } catch (error) {
      sendError(res, error, "saving the athlete's status");
    }
  });

  app.post(`${base}/waivers`, requireAuth, sessionsEnabled, async (req: AuthenticatedRequest, res) => {
    try {
      const athlete = await athleteFor(req, res, "writeCoach");
      if (!athlete) return;
      const id = await markWaiver(athlete, waiverMarkSchema.parse(req.body), req.session.user!.id);
      res.status(201).json({ id });
    } catch (error) {
      sendError(res, error, "marking the waiver");
    }
  });

  app.post(`${base}/waivers/:waiverId/void`, requireAuth, sessionsEnabled, async (req: AuthenticatedRequest, res) => {
    try {
      const athlete = await athleteFor(req, res, "writeCoach");
      if (!athlete) return;
      const waiverId = uuid.safeParse(req.params.waiverId);
      if (!waiverId.success || !(await voidWaiver(athlete, waiverId.data, req.session.user!.id))) {
        return res.status(404).json({ message: "This waiver record was not found or is already voided" });
      }
      res.json({ success: true });
    } catch (error) {
      sendError(res, error, "voiding the waiver");
    }
  });

  app.put(`${base}/safety-info`, requireAuth, sessionsEnabled, async (req: AuthenticatedRequest, res) => {
    try {
      const athlete = await athleteFor(req, res, "writeSafety");
      if (!athlete) return;
      const { updatedAt, ...info } = req.body ?? {};
      await saveSafetyInfo(athlete, safetyInfoSchema.parse(info), updatedAtSchema.parse(updatedAt), req.session.user!.id);
      res.json({ success: true });
    } catch (error) {
      sendError(res, error, "saving the safety information");
    }
  });
}
