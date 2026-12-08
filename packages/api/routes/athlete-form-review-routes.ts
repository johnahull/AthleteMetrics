/**
 * Sprint form reviews (AM-FEAT-028)
 *
 * SECURITY MODEL:
 * - The athlete (user.id === athleteId, NOT a session athleteId or role) reads all their own rows. Writers (coach /
 *   org_admin / site admin) of a row's organization read and write it. Everyone else, parents and teammates included, gets 404.
 *   Roles are always the caller's role in the ROW's organization (getOrgRole), never session.user.role.
 * - Edit: the author only. Delete: the author, an org admin of the row's organization, or a site admin.
 */

import type { Express, Response } from "express";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { athleteFormReviews, events, organizations, users } from "@shared/schema";
import { formReviewUpdateSchema, runLinkIssue, youtubeCanonicalUrl, youtubeVideoId } from "@shared/athlete-form-reviews";
import { getOrgRole, isMeasurementWriterRole, writerOrgIds } from "../permissions/measurement-helpers";
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from "../lib/pg-error";
import { createFormReview, eventInOrganization, runInSession } from "../services/athlete-form-review-service";

const NOT_FOUND = { message: "Form review not found" };
const DUPLICATE = { message: "This video is already recorded for this athlete" };

type Membership = { organizationId: string };
const uuid = z.string().uuid();

function sendError(res: Response, error: unknown, what: string) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ message: "Invalid form review", errors: error.errors });
  }
  console.error(`${what} error:`, error);
  return res.status(500).json({ message: `An error occurred while ${what}` });
}

export function registerAthleteFormReviewRoutes(app: Express) {
  app.get("/api/athletes/:athleteId/form-reviews", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user!;
      const athleteId = uuid.safeParse(req.params.athleteId);
      if (!athleteId.success) return res.status(404).json(NOT_FOUND);
      const isSelf = user.id === athleteId.data;

      // The athlete's organizations, plus any organization they have left but that still holds reviews (history)
      const memberships = (await storage.getUserOrganizations(athleteId.data)) ?? [];
      const reviewed = await db.selectDistinct({ organizationId: athleteFormReviews.organizationId })
        .from(athleteFormReviews).where(eq(athleteFormReviews.athleteId, athleteId.data));
      const writers = await writerOrgIds(user, [...memberships.map((m: Membership) => m.organizationId), ...reviewed.map((r) => r.organizationId)]);
      if (!isSelf && writers.size === 0) return res.status(404).json(NOT_FOUND);

      const visible = isSelf
        ? eq(athleteFormReviews.athleteId, athleteId.data)
        : and(eq(athleteFormReviews.athleteId, athleteId.data), inArray(athleteFormReviews.organizationId, [...writers]));
      const rows = await db.select({
        id: athleteFormReviews.id,
        athleteId: athleteFormReviews.athleteId,
        organizationId: athleteFormReviews.organizationId,
        organizationName: organizations.name,
        authorId: athleteFormReviews.authorId,
        authorName: users.fullName,
        eventId: athleteFormReviews.eventId,
        eventName: events.name,
        videoId: athleteFormReviews.videoId,
        videoUrl: athleteFormReviews.videoUrl,
        source: athleteFormReviews.source,
        title: athleteFormReviews.title,
        sprintPhase: athleteFormReviews.sprintPhase,
        cue: athleteFormReviews.cue,
        drill: athleteFormReviews.drill,
        summary: athleteFormReviews.summary,
        mediaReleaseConfirmed: athleteFormReviews.mediaReleaseConfirmed,
        reviewedOn: athleteFormReviews.reviewedOn,
        sessionDate: athleteFormReviews.sessionDate,
        runId: athleteFormReviews.runId,
        includeOnReports: athleteFormReviews.includeOnReports,
        createdAt: athleteFormReviews.createdAt,
        updatedAt: athleteFormReviews.updatedAt,
      })
        .from(athleteFormReviews)
        .innerJoin(organizations, eq(organizations.id, athleteFormReviews.organizationId))
        .leftJoin(users, eq(users.id, athleteFormReviews.authorId))
        .leftJoin(events, eq(events.id, athleteFormReviews.eventId))
        .where(visible)
        .orderBy(desc(athleteFormReviews.reviewedOn), desc(athleteFormReviews.createdAt));

      // Where a review can be added: the athlete's CURRENT organizations in which the viewer is a writer (writer-only, even for the athlete)
      const current = new Set(memberships.map((m: Membership) => m.organizationId));
      const writableIds = [...writers].filter((id) => current.has(id));
      const writableOrganizations = writableIds.length === 0
        ? []
        : await db.select({ id: organizations.id, name: organizations.name }).from(organizations).where(inArray(organizations.id, writableIds));

      res.json({ reviews: rows, writableOrganizations });
    } catch (error) {
      sendError(res, error, "fetching form reviews");
    }
  });

  app.post("/api/athletes/:athleteId/form-reviews", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user!;
      const athleteId = uuid.safeParse(req.params.athleteId);
      if (!athleteId.success) return res.status(404).json(NOT_FOUND);

      const { results: [result] } = await createFormReview([{ ...req.body, athleteId: athleteId.data }], user);
      switch (result.status) {
        case "created": return res.status(201).json({ review: result.review });
        case "duplicate": return res.status(409).json(DUPLICATE);
        case "rejected":
          if (result.reason === "invalid") return res.status(400).json({ message: "Invalid form review", errors: result.errors });
          if (result.reason === "invalid_event") return res.status(400).json({ message: "Event does not belong to this organization" });
          if (result.reason === "invalid_run") return res.status(400).json({ message: "That run does not belong to this athlete on the session date" });
          return res.status(404).json(NOT_FOUND);
      }
    } catch (error) {
      sendError(res, error, "creating the form review");
    }
  });

  app.patch("/api/athlete-form-reviews/:id", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user!;
      const id = uuid.safeParse(req.params.id);
      if (!id.success) return res.status(404).json(NOT_FOUND);
      const [review] = await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, id.data));
      if (!review || !isMeasurementWriterRole(await getOrgRole(user, review.organizationId))) return res.status(404).json(NOT_FOUND);
      // They can already see the row, so 403 reveals nothing. A row whose author account is gone (author_id null) matches
      // nobody, so it can no longer be edited; an org admin can still delete it.
      if (review.authorId !== user.id) return res.status(403).json({ message: "Only the author can edit a form review" });

      const { videoUrl, ...rest } = formReviewUpdateSchema.parse(req.body);
      if (rest.eventId && !(await eventInOrganization(rest.eventId, review.organizationId))) {
        return res.status(400).json({ message: "Event does not belong to this organization" });
      }
      const video = videoUrl === undefined ? {} : (() => {
        const videoId = youtubeVideoId(videoUrl)!; // the schema already proved it parses
        return { videoId, videoUrl: youtubeCanonicalUrl(videoId) };
      })();

      try {
        // The row is locked while the link is checked, so two edits of one row cannot each pass against the other's old state.
        // The link is validated as the row would be after the update; only a CHANGED link is looked up again, so a form that
        // posts every field does not fail because an old run was later unverified.
        const outcome = await db.transaction(async (tx) => {
          const [locked] = await tx.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, review.id)).for("update");
          if (!locked) return { status: 404 as const }; // deleted by someone else since the read above
          const link = {
            sessionDate: rest.sessionDate !== undefined ? rest.sessionDate : locked.sessionDate,
            runId: rest.runId !== undefined ? rest.runId : locked.runId,
          };
          const linkIssue = runLinkIssue(link);
          if (linkIssue) return { status: 400 as const, message: linkIssue };
          const changed = link.sessionDate !== locked.sessionDate || link.runId !== locked.runId;
          if (link.runId && changed && !(await runInSession(locked.athleteId, locked.organizationId, link.sessionDate!, link.runId))) {
            return { status: 400 as const, message: "That run does not belong to this athlete on the session date" };
          }
          const [updated] = await tx.update(athleteFormReviews).set({ ...rest, ...video, updatedAt: new Date() })
            .where(eq(athleteFormReviews.id, locked.id)).returning();
          return { status: 200 as const, review: updated };
        });
        if (outcome.status === 404) return res.status(404).json(NOT_FOUND);
        if (outcome.status === 400) return res.status(400).json({ message: outcome.message });
        res.json({ review: outcome.review });
      } catch (error) {
        if (getPgErrorCode(error) === PG_UNIQUE_VIOLATION) return res.status(409).json(DUPLICATE);
        throw error;
      }
    } catch (error) {
      sendError(res, error, "updating the form review");
    }
  });

  app.delete("/api/athlete-form-reviews/:id", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user!;
      const id = uuid.safeParse(req.params.id);
      if (!id.success) return res.status(404).json(NOT_FOUND);
      const [review] = await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, id.data));
      const role = review ? await getOrgRole(user, review.organizationId) : undefined;
      if (!review || !isMeasurementWriterRole(role)) return res.status(404).json(NOT_FOUND);
      if (review.authorId !== user.id && role !== "org_admin" && role !== "site_admin") {
        return res.status(403).json({ message: "Only the author, an organization admin or a site admin can delete a form review" });
      }

      await db.delete(athleteFormReviews).where(eq(athleteFormReviews.id, review.id));
      res.status(204).end();
    } catch (error) {
      sendError(res, error, "deleting the form review");
    }
  });
}
