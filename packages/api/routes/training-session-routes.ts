/**
 * Coach sessions and saved locations (AM-FEAT-038)
 *
 * SECURITY MODEL: only a coach or org admin of the ROW's organization (hasOrgRole, never session.user.role) or a site
 * admin, and only while that organization has Sessions on. Everyone else gets the same 404 as for an unknown row.
 * These answers hold addresses and booking counts: never reuse them for a family or the public page.
 */

import type { Express, Request, Response } from "express";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { requireSessionsEnabled } from "../middleware/require-sessions-enabled";
import { getPgErrorCode } from "../lib/pg-error";
import { hasOrgRole } from "../permissions/measurement-helpers";
import {
  cancelSession, createLocation, createSession, deleteSession, getSession, listLocations, listWeek, locationOrganizationId, retireLocation,
  sessionOrganizationId, updateLocation, updateSession,
} from "../services/training-session-service";
import { cancelRepeat, changeRepeat, createRepeat, extendRepeat, findClashes, listRepeat } from "../services/session-repeat-service";
import { SessionRuleError } from "../services/session-changes";
import { sessionCancelSchema, sessionCreateSchema, sessionDateSchema, sessionLocationSchema, sessionUpdateSchema } from "@shared/training-sessions";
import { repeatCancelSchema, repeatChangeSchema, repeatClashSchema, repeatCreateSchema, repeatExtendSchema } from "@shared/session-repeats";

const uuid = z.string().uuid();

/** Signed in, and a coach of the organization that owns the row in the URL, which has Sessions on */
export const coachOf = (organizationOf: (id: string) => string | Promise<string | undefined>) => [
  requireAuth,
  requireSessionsEnabled(async (req: Request) => {
    const id = uuid.safeParse(req.params.id);
    const organizationId = id.success ? await organizationOf(id.data) : undefined;
    return (await hasOrgRole(req.session.user!, organizationId, "coach")) ? organizationId : undefined;
  }),
];
export const ofOrganization = coachOf((id) => id);
export const ofSession = coachOf(sessionOrganizationId);
const ofLocation = coachOf(locationOrganizationId);

export const handle = (what: string, handler: (req: AuthenticatedRequest, res: Response) => Promise<unknown>) =>
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues[0]?.message ?? "Invalid input", errors: error.issues });
      if (error instanceof SessionRuleError) return res.status(error.status).json({ message: error.message, code: error.code, ...error.details });
      // Not the error itself: the message of a database error holds the query parameters
      console.error(`${what} error:`, getPgErrorCode(error) ?? (error instanceof Error ? error.name : "unknown error"));
      res.status(500).json({ message: `An error occurred while ${what}` });
    }
  };

const weeksSchema = z.coerce.number().int().min(1).max(6).optional();

export function registerTrainingSessionRoutes(app: Express) {
  app.get("/api/organizations/:id/session-locations", ofOrganization, handle("loading locations", async (req, res) => {
    res.json(await listLocations(req.params.id));
  }));
  app.post("/api/organizations/:id/session-locations", ofOrganization, handle("saving the location", async (req, res) => {
    res.status(201).json(await createLocation(req.params.id, req.session.user!.id, sessionLocationSchema.parse(req.body)));
  }));
  app.put("/api/session-locations/:id", ofLocation, handle("saving the location", async (req, res) => {
    res.json(await updateLocation(req.params.id, req.session.user!.id, sessionLocationSchema.parse(req.body)));
  }));
  app.post("/api/session-locations/:id/retire", ofLocation, handle("retiring the location", async (req, res) => {
    res.json(await retireLocation(req.params.id, req.session.user!.id));
  }));

  // ?week= any date in the week; without it, this week. ?weeks= that many from there, for the month view
  app.get("/api/organizations/:id/sessions", ofOrganization, handle("loading sessions", async (req, res) => {
    res.json(await listWeek(req.params.id, sessionDateSchema.optional().parse(req.query.week), weeksSchema.parse(req.query.weeks)));
  }));
  app.post("/api/organizations/:id/sessions", ofOrganization, handle("creating the session", async (req, res) => {
    res.status(201).json(await createSession(req.params.id, req.session.user!.id, sessionCreateSchema.parse(req.body)));
  }));
  app.get("/api/sessions/:id", ofSession, handle("loading the session", async (req, res) => {
    res.json(await getSession(req.params.id));
  }));
  app.put("/api/sessions/:id", ofSession, handle("saving the session", async (req, res) => {
    res.json(await updateSession(req.params.id, req.session.user!.id, sessionUpdateSchema.parse(req.body)));
  }));
  app.post("/api/sessions/:id/cancel", ofSession, handle("cancelling the session", async (req, res) => {
    res.json(await cancelSession(req.params.id, req.session.user!.id, sessionCancelSchema.parse(req.body ?? {}).note));
  }));
  app.delete("/api/sessions/:id", ofSession, handle("deleting the session", async (req, res) => {
    await deleteSession(req.params.id, req.session.user!.id);
    res.json({ id: req.params.id });
  }));

  // Repeating sessions
  app.post("/api/organizations/:id/session-repeats", ofOrganization, handle("creating the sessions", async (req, res) => {
    res.status(201).json(await createRepeat(req.params.id, req.session.user!.id, repeatCreateSchema.parse(req.body)));
  }));
  // Writes nothing
  app.post("/api/organizations/:id/session-repeats/clashes", ofOrganization, handle("checking the dates", async (req, res) => {
    res.json(await findClashes(req.params.id, repeatClashSchema.parse(req.body).dates));
  }));
  app.get("/api/sessions/:id/repeat", ofSession, handle("loading the dates", async (req, res) => {
    res.json(await listRepeat(req.params.id));
  }));
  // Without planId nothing is saved: the answer says what would happen
  app.post("/api/sessions/:id/repeat/change", ofSession, handle("changing the sessions", async (req, res) => {
    res.json(await changeRepeat(req.params.id, req.session.user!.id, repeatChangeSchema.parse(req.body)));
  }));
  app.post("/api/sessions/:id/repeat/cancel", ofSession, handle("cancelling the sessions", async (req, res) => {
    res.json({ cancelled: await cancelRepeat(req.params.id, req.session.user!.id, repeatCancelSchema.parse(req.body)) });
  }));
  app.post("/api/sessions/:id/repeat/dates", ofSession, handle("adding the dates", async (req, res) => {
    res.status(201).json(await extendRepeat(req.params.id, req.session.user!.id, repeatExtendSchema.parse(req.body)));
  }));
}
