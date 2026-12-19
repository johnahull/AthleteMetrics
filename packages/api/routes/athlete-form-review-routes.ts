/**
 * Sprint form reviews (AM-FEAT-028)
 *
 * SECURITY MODEL:
 * - The athlete (user.id === athleteId, NOT a session athleteId or role) reads all their own rows. Writers (coach /
 *   org_admin / site admin) of a row's organization read and write it. Everyone else, parents and teammates included, gets 404.
 *   Roles are always the caller's role in the ROW's organization (getOrgRole), never session.user.role.
 * - Edit: the author only. Delete: the author, an org admin of the row's organization, or a site admin.
 * - Kinogram image (AM-FEAT-035): any writer of the row's organization uploads, replaces or removes it; it is read with the
 *   same gate as the row. The object lives in the private bucket and is deleted with the row on every delete path.
 * - The image upload also accepts a read_write API token (AM-FEAT-037), with the MCP switches on.
 */

import type { Express, RequestHandler, Response } from "express";
import multer from "multer";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { athleteFormReviews, events, organizations, users } from "@shared/schema";
import { getOrgRole, isMeasurementWriterRole, writerOrgIds } from "../permissions/measurement-helpers";
import { createFormReview, formReviewRejectionMessage, updateFormReview } from "../services/athlete-form-review-service";
import { deleteFormReview, storeKinogram } from "../services/form-review-image-service";
import { requireApiToken } from "../middleware/api-token-auth";
import { requireMcpEnabled } from "../mcp/enabled";
import { mcpOrganizations } from "../mcp/access";
import { recordMcpCall } from "../mcp/audit";
import type { SessionUser } from "../utils/auth-helpers";
import { deleteObjects, formReviewImageKey, getObjectStream, isMediaStorageConfigured } from "../services/media-storage";

const NOT_FOUND = { message: "Form review not found" };
const DUPLICATE = { message: "This video is already recorded for this athlete" };
const NOT_AN_IMAGE = { message: "That file is not a usable image" };
const passThrough: RequestHandler = (_req, _res, next) => next();

/** A Bearer header means API token and nothing else (no fallback to a cookie); otherwise the session, as everywhere */
const sessionOrApiToken: RequestHandler = (req, res, next) => {
  if (!/^bearer /i.test(req.get("authorization") ?? "")) return requireAuth(req, res, next);
  requireMcpEnabled(req, res, () => {
    void requireApiToken(req, res, () => {
      if (req.apiToken!.scope !== "read_write") return res.status(403).json({ message: "This token cannot write" });
      next();
    });
  });
};

/** multer for one kinogram, in memory; the size limit is read per request (MAX_KINOGRAM_FILE_SIZE, default 5 MB) */
const kinogramUpload = (): RequestHandler => multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: (parseInt(process.env.MAX_KINOGRAM_FILE_SIZE || "", 10) || 5242880), files: 1 },
}).single("file");

type Membership = { organizationId: string };
const uuid = z.string().uuid();

function sendError(res: Response, error: unknown, what: string) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ message: "Invalid form review", errors: error.issues });
  }
  console.error(`${what} error:`, error);
  return res.status(500).json({ message: `An error occurred while ${what}` });
}

export function registerAthleteFormReviewRoutes(app: Express, { uploadLimiter = passThrough }: { uploadLimiter?: RequestHandler } = {}) {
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
        hasImage: athleteFormReviews.hasImage,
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
          return res.status(result.reason === "not_found" ? 404 : 400).json({ message: formReviewRejectionMessage(result) });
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

      const outcome = await updateFormReview(review, req.body);
      if (outcome.status !== 200) return res.status(outcome.status).json({ message: outcome.message });
      res.json({ review: outcome.review });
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

      await deleteFormReview(review.id);
      res.status(204).end();
    } catch (error) {
      sendError(res, error, "deleting the form review");
    }
  });

  /** The review if the caller is a writer (coach / org admin / site admin) of ITS organization, else undefined */
  const writableReview = async (user: AuthenticatedRequest["session"]["user"], rawId: string) => {
    const id = uuid.safeParse(rawId);
    if (!id.success) return undefined;
    const [review] = await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, id.data));
    return review && isMeasurementWriterRole(await getOrgRole(user!, review.organizationId)) ? review : undefined;
  };

  // AM-FEAT-037: the only /api route that also takes an API token (a kinogram does not fit in /mcp's JSON body)
  app.post("/api/athlete-form-reviews/:id/image", sessionOrApiToken, uploadLimiter, async (req: AuthenticatedRequest, res) => {
    const token = req.apiToken;
    const user = token ? req.user as SessionUser : req.session.user!;
    // What the audit row may name: filled only once the caller has passed the gate
    const scope: { athleteId?: string; organizationId?: string } = {};
    try {
      // Gate before the body is read, so nobody else can make the server buffer a file
      const review = await writableReview(user, req.params.id);
      if (!review) return res.status(404).json(NOT_FOUND);
      // A token also needs the organization's MCP switch, like every MCP tool
      if (token && !(await mcpOrganizations(user.id)).some((o) => o.id === review.organizationId)) return res.status(404).json(NOT_FOUND);
      scope.athleteId = review.athleteId;
      scope.organizationId = review.organizationId;
      if (!isMediaStorageConfigured()) return res.status(503).json({ message: "Image storage is not configured" });

      const uploadError = await new Promise<unknown>((resolve) => kinogramUpload()(req, res, resolve));
      if (uploadError instanceof multer.MulterError) {
        return uploadError.code === "LIMIT_FILE_SIZE"
          ? res.status(413).json({ message: "Image is too large" })
          : res.status(400).json({ message: "Send one image in the field \"file\"" });
      }
      if (uploadError) throw uploadError;
      if (!req.file) return res.status(400).json({ message: "Send one image in the field \"file\"" });

      const outcome = await storeKinogram(review, req.file, user.id);
      if (outcome === "not_an_image") return res.status(400).json(NOT_AN_IMAGE);
      if (outcome === "gone") return res.status(404).json(NOT_FOUND);
      res.json({ hasImage: true });
    } catch (error) {
      sendError(res, error, "uploading the image");
    } finally {
      // Like every MCP tool: a token call is audited whether it succeeded or was refused
      if (token) await recordMcpCall({ user, token, ipAddress: req.ip, userAgent: req.get("user-agent") }, "upload_form_review_image", scope);
    }
  });

  app.delete("/api/athlete-form-reviews/:id/image", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const review = await writableReview(req.session.user, req.params.id);
      if (!review) return res.status(404).json(NOT_FOUND);
      const outcome = await db.transaction(async (tx) => {
        const [locked] = await tx.select({ hasImage: athleteFormReviews.hasImage, videoId: athleteFormReviews.videoId })
          .from(athleteFormReviews).where(eq(athleteFormReviews.id, review.id)).for("update");
        if (!locked || !locked.hasImage) return "nothing" as const;
        // Only while a video stays, so the row is never left empty
        if (locked.videoId === null) return "empty" as const;
        await tx.update(athleteFormReviews).set({ hasImage: false, updatedAt: new Date() }).where(eq(athleteFormReviews.id, review.id));
        return "removed" as const;
      });
      if (outcome === "empty") return res.status(400).json({ message: "Delete the review instead" });
      // After the commit, like every other delete path: a rollback can never leave a row claiming an image that is gone
      if (outcome === "removed") await deleteObjects([formReviewImageKey(review.organizationId, review.id)]);
      res.status(204).end();
    } catch (error) {
      sendError(res, error, "removing the image");
    }
  });

  // Read gate as for the list: the athlete themself, or a writer of the review's organization; everyone else 404
  app.get("/api/athlete-form-reviews/:id/image", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user!;
      const id = uuid.safeParse(req.params.id);
      if (!id.success) return res.status(404).json(NOT_FOUND);
      const [review] = await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, id.data));
      const allowed = review && (review.athleteId === user.id || isMeasurementWriterRole(await getOrgRole(user, review.organizationId)));
      if (!allowed || !review.hasImage) return res.status(404).json(NOT_FOUND);
      const body = await getObjectStream(formReviewImageKey(review.organizationId, review.id));
      if (!body) return res.status(404).json(NOT_FOUND);
      res.set({
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      });
      body.on("error", (error) => {
        console.error("streaming a form review image error:", error);
        res.destroy(error);
      });
      body.pipe(res);
    } catch (error) {
      sendError(res, error, "fetching the image");
    }
  });
}
