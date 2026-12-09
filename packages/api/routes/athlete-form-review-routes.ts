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
 */

import type { Express, RequestHandler, Response } from "express";
import multer from "multer";
import sharp from "sharp";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { athleteFormReviews, events, organizations, users } from "@shared/schema";
import { formReviewUpdateSchema, runLinkIssue, youtubeCanonicalUrl, youtubeVideoId } from "@shared/athlete-form-reviews";
import { getOrgRole, isMeasurementWriterRole, writerOrgIds } from "../permissions/measurement-helpers";
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from "../lib/pg-error";
import { createFormReview, eventInOrganization, notifyAthlete, runInSession } from "../services/athlete-form-review-service";
import {
  deleteObjects, formReviewImageColumns, formReviewImageKey, formReviewImageKeys, getObjectStream, isMediaStorageConfigured, putObject,
} from "../services/media-storage";

const NOT_FOUND = { message: "Form review not found" };
const DUPLICATE = { message: "This video is already recorded for this athlete" };
const NOT_AN_IMAGE = { message: "That file is not a usable image" };
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const REAL_FORMATS = new Set(["jpeg", "png", "webp"]);
const KINOGRAM_MAX_SIDE = 2400;
const passThrough: RequestHandler = (_req, _res, next) => next();

/** multer for one kinogram, in memory; the size limit is read per request (MAX_KINOGRAM_FILE_SIZE, default 5 MB) */
const kinogramUpload = (): RequestHandler => multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: (parseInt(process.env.MAX_KINOGRAM_FILE_SIZE || "", 10) || 5242880), files: 1 },
}).single("file");

/**
 * Decode and re-encode as JPEG. rotate() applies the EXIF orientation; the output carries no metadata, so EXIF (GPS,
 * camera, time) is stripped. Throws when the bytes are not a decodable image.
 */
const reencodeKinogram = (input: Buffer) => sharp(input, { limitInputPixels: 40_000_000, failOn: "error" })
  .rotate()
  .resize({ width: KINOGRAM_MAX_SIDE, height: KINOGRAM_MAX_SIDE, fit: "inside", withoutEnlargement: true })
  .jpeg({ quality: 85 })
  .toBuffer();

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
      const video = videoUrl === undefined ? {} : videoUrl === null ? { videoId: null, videoUrl: null } : (() => {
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
          if (videoUrl === null && !locked.hasImage) return { status: 400 as const, message: "A review needs a video or an image" };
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

      const deleted = await db.delete(athleteFormReviews).where(eq(athleteFormReviews.id, review.id))
        .returning(formReviewImageColumns);
      await deleteObjects(formReviewImageKeys(deleted));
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

  app.post("/api/athlete-form-reviews/:id/image", requireAuth, uploadLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      // Gate before the body is read, so nobody else can make the server buffer a file
      const review = await writableReview(req.session.user, req.params.id);
      if (!review) return res.status(404).json(NOT_FOUND);
      if (!isMediaStorageConfigured()) return res.status(503).json({ message: "Image storage is not configured" });

      const uploadError = await new Promise<unknown>((resolve) => kinogramUpload()(req, res, resolve));
      if (uploadError instanceof multer.MulterError) {
        return uploadError.code === "LIMIT_FILE_SIZE"
          ? res.status(413).json({ message: "Image is too large" })
          : res.status(400).json({ message: "Send one image in the field \"file\"" });
      }
      if (uploadError) throw uploadError;
      if (!req.file) return res.status(400).json({ message: "Send one image in the field \"file\"" });
      if (!IMAGE_TYPES.has(req.file.mimetype)) return res.status(400).json(NOT_AN_IMAGE);

      let jpeg: Buffer;
      try {
        // The decoder decides by the bytes, so check the real format too (an SVG or GIF can claim image/png)
        const format = (await sharp(req.file.buffer, { limitInputPixels: 40_000_000 }).metadata()).format;
        if (!format || !REAL_FORMATS.has(format)) return res.status(400).json(NOT_AN_IMAGE);
        jpeg = await reencodeKinogram(req.file.buffer);
      } catch {
        return res.status(400).json(NOT_AN_IMAGE);
      }

      // Replace = overwrite the same key. The put and the mark run under the row lock, so a concurrent image removal
      // (same lock) cannot leave the row claiming an image whose object was just deleted.
      const key = formReviewImageKey(review.organizationId, review.id);
      const marked = await db.transaction(async (tx) => {
        const [locked] = await tx.select({ id: athleteFormReviews.id, hasImage: athleteFormReviews.hasImage, videoId: athleteFormReviews.videoId })
          .from(athleteFormReviews).where(eq(athleteFormReviews.id, review.id)).for("update");
        if (!locked) return null; // deleted by someone else meanwhile
        await putObject(key, jpeg, "image/jpeg");
        try {
          await tx.update(athleteFormReviews).set({ hasImage: true, updatedAt: new Date() }).where(eq(athleteFormReviews.id, review.id));
        } catch (error) {
          if (!locked.hasImage) await deleteObjects([key]);
          throw error;
        }
        // The first image of an image-only review is when that review is complete: announce it now (create did not)
        return { firstOfImageOnly: !locked.hasImage && locked.videoId === null };
      });
      if (!marked) {
        await deleteObjects([key]);
        return res.status(404).json(NOT_FOUND);
      }
      // Best effort: the image is stored, so a notification failure must not turn the upload into an error
      if (marked.firstOfImageOnly) await notifyAthlete(review.athleteId, review.organizationId, req.session.user!.id).catch((error) => console.error("notify after kinogram upload failed:", error));
      res.json({ hasImage: true });
    } catch (error) {
      sendError(res, error, "uploading the image");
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
