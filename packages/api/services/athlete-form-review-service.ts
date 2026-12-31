/**
 * Sprint form reviews (AM-FEAT-028): the single create path (routes call it; a future integration can too).
 *
 * Per item: validation, writer role in the ROW's organization (getOrgRole, never session.user.role), athlete is a
 * current member, event belongs to the organization. Then insert; a duplicate (same org + athlete + video) is skipped.
 * After the loop the athlete gets ONE push and ONE email per call, at most one per 10 minutes (best effort: a failure is logged, never fails the save).
 */

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import { athleteFormReviews, events, measurements, notificationPreferences, users, type AthleteFormReview } from "@shared/schema";
import { formReviewCreateSchema, formReviewUpdateSchema, runLinkIssue, videoOrImageIssue, youtubeCanonicalUrl, youtubeVideoId } from "@shared/athlete-form-reviews";
import { isUnder13OrUnknownDob } from "@shared/coppa-utils";
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from "../lib/pg-error";
import { getOrgRole, isMeasurementWriterRole } from "../permissions/measurement-helpers";
import { emailService } from "./email-service";
import { getPushNotificationService, type NotificationPayload } from "./push-notification-service";
import { appUrl } from "../utils/url-utils";

type Actor = Parameters<typeof getOrgRole>[0];

const itemSchema = formReviewCreateSchema.extend({ athleteId: z.string().uuid() });

export type FormReviewResult =
  | { status: "created"; review: AthleteFormReview }
  | { status: "duplicate"; review?: AthleteFormReview } // the row already there (absent only if deleted meanwhile)
  | { status: "rejected"; reason: "invalid"; errors: z.ZodIssue[] }
  | { status: "rejected"; reason: "not_found" | "invalid_event" | "invalid_run" };

const EVENT_MESSAGE = "Event does not belong to this organization";
const RUN_MESSAGE = "That run does not belong to this athlete on the session date";

/** The text a caller may read for a rejected item (REST and MCP) */
export function formReviewRejectionMessage(result: Extract<FormReviewResult, { status: "rejected" }>): string {
  switch (result.reason) {
    case "invalid": return `Invalid form review: ${result.errors.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; ")}`;
    case "invalid_event": return EVENT_MESSAGE;
    case "invalid_run": return RUN_MESSAGE;
    case "not_found": return "Form review not found";
  }
}

const NOTIFY_WINDOW_MS = 10 * 60_000;
// shortcut: in-memory, resets on restart and is per-process; move to the database if the server is ever clustered
const lastNotifiedAt = new Map<string, number>(); // athleteId -> ms of the last notification

export function resetFormReviewNotificationThrottle(): void {
  lastNotifiedAt.clear();
}

/** An event may be linked only when it belongs to the row's own organization (a null-org event never matches). */
export async function eventInOrganization(eventId: string, organizationId: string): Promise<boolean> {
  const [event] = await db.select({ organizationId: events.organizationId }).from(events).where(eq(events.id, eventId));
  return event?.organizationId === organizationId;
}

/** A verified measurement of this athlete in this organization on that day carries the device run id (the link is checked, never trusted). */
export async function runInSession(athleteId: string, organizationId: string, sessionDate: string, runId: string): Promise<boolean> {
  const [row] = await db.select({ id: measurements.id }).from(measurements).where(and(
    eq(measurements.userId, athleteId),
    eq(measurements.organizationId, organizationId),
    eq(measurements.date, sessionDate),
    eq(measurements.isVerified, true),
    sql`${measurements.calculationMetadata}->>'runId' = ${runId}`,
  )).limit(1);
  return row !== undefined;
}

/** source says where the rows came from; it is chosen by the server-side caller, never by the client's input */
export async function createFormReview(items: unknown[], actor: Actor, { source }: { source?: string } = {}): Promise<{ results: FormReviewResult[] }> {
  const memberOrgs = new Map<string, Set<string>>(); // athleteId -> organization ids where they are an athlete
  const createdByAthlete = new Map<string, string>(); // athleteId -> organizationId of a created row
  const results: FormReviewResult[] = [];

  for (const raw of items) {
    const parsed = itemSchema.safeParse(raw);
    if (!parsed.success) {
      results.push({ status: "rejected", reason: "invalid", errors: parsed.error.issues });
      continue;
    }
    const { athleteId, videoUrl, withImage, ...input } = parsed.data;
    const mediaIssue = videoOrImageIssue({ videoUrl, withImage });
    if (mediaIssue) {
      results.push({ status: "rejected", reason: "invalid", errors: [{ code: "custom", path: ["videoUrl"], message: mediaIssue }] });
      continue;
    }

    if (!isMeasurementWriterRole(await getOrgRole(actor, input.organizationId))) {
      results.push({ status: "rejected", reason: "not_found" });
      continue;
    }
    if (!memberOrgs.has(athleteId)) {
      const memberships = (await storage.getUserOrganizations(athleteId)) ?? [];
      memberOrgs.set(athleteId, new Set(memberships.filter((m: { role: string }) => m.role === "athlete").map((m: { organizationId: string }) => m.organizationId)));
    }
    if (!memberOrgs.get(athleteId)!.has(input.organizationId)) {
      results.push({ status: "rejected", reason: "not_found" });
      continue;
    }
    if (input.eventId && !(await eventInOrganization(input.eventId, input.organizationId))) {
      results.push({ status: "rejected", reason: "invalid_event" });
      continue;
    }

    const linkIssue = runLinkIssue(input);
    if (linkIssue) {
      results.push({ status: "rejected", reason: "invalid", errors: [{ code: "custom", path: ["runId"], message: linkIssue }] });
      continue;
    }
    if (input.runId && !(await runInSession(athleteId, input.organizationId, input.sessionDate!, input.runId))) {
      results.push({ status: "rejected", reason: "invalid_run" });
      continue;
    }

    // the schema already proved a present link parses; an image-only review (withImage) has no video until the coach adds one
    const videoId = videoUrl ? youtubeVideoId(videoUrl)! : null;
    const [review] = await db.insert(athleteFormReviews)
      .values({ ...input, source, athleteId, authorId: actor.id, videoId, videoUrl: videoId && youtubeCanonicalUrl(videoId) })
      .onConflictDoNothing({ target: [athleteFormReviews.organizationId, athleteFormReviews.athleteId, athleteFormReviews.videoId] })
      .returning();
    if (!review) {
      // videoId is not null here: an image-only row never conflicts
      const [existing] = await db.select().from(athleteFormReviews).where(and(
        eq(athleteFormReviews.organizationId, input.organizationId), eq(athleteFormReviews.athleteId, athleteId), eq(athleteFormReviews.videoId, videoId!),
      ));
      results.push({ status: "duplicate", review: existing });
      continue;
    }
    // One nudge per athlete per call: the first created row's organization (its push settings) applies. An image-only
    // review is announced by the image route once its image is on file, so a failed upload (rolled back) never notifies.
    if (videoId && !createdByAthlete.has(athleteId)) createdByAthlete.set(athleteId, review.organizationId);
    results.push({ status: "created", review });
  }

  for (const [athleteId, organizationId] of createdByAthlete) {
    await notifyAthlete(athleteId, organizationId, actor.id);
  }
  return { results };
}

export type FormReviewUpdateResult =
  | { status: 200; review: AthleteFormReview }
  | { status: 400 | 404 | 409; message: string };

/** Update a review the caller has already been authorized to edit. Throws ZodError on invalid input. */
export async function updateFormReview(review: { id: string; organizationId: string }, input: unknown): Promise<FormReviewUpdateResult> {
  const { videoUrl, ...rest } = formReviewUpdateSchema.parse(input);
  if (rest.eventId && !(await eventInOrganization(rest.eventId, review.organizationId))) {
    return { status: 400, message: EVENT_MESSAGE };
  }
  const video = videoUrl === undefined ? {} : videoUrl === null ? { videoId: null, videoUrl: null } : (() => {
    const videoId = youtubeVideoId(videoUrl)!; // the schema already proved it parses
    return { videoId, videoUrl: youtubeCanonicalUrl(videoId) };
  })();

  try {
    // The row is locked while the link is checked, so two edits of one row cannot each pass against the other's old state.
    // The link is validated as the row would be after the update; only a CHANGED link is looked up again, so a form that
    // posts every field does not fail because an old run was later unverified.
    return await db.transaction(async (tx): Promise<FormReviewUpdateResult> => {
      const [locked] = await tx.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, review.id)).for("update");
      if (!locked) return { status: 404, message: "Form review not found" }; // deleted by someone else since the caller read it
      if (videoUrl === null && !locked.hasImage) return { status: 400, message: "A review needs a video or an image" };
      const link = {
        sessionDate: rest.sessionDate !== undefined ? rest.sessionDate : locked.sessionDate,
        runId: rest.runId !== undefined ? rest.runId : locked.runId,
      };
      const linkIssue = runLinkIssue(link);
      if (linkIssue) return { status: 400, message: linkIssue };
      const changed = link.sessionDate !== locked.sessionDate || link.runId !== locked.runId;
      if (link.runId && changed && !(await runInSession(locked.athleteId, locked.organizationId, link.sessionDate!, link.runId))) {
        return { status: 400, message: RUN_MESSAGE };
      }
      const [updated] = await tx.update(athleteFormReviews).set({ ...rest, ...video, updatedAt: new Date() })
        .where(eq(athleteFormReviews.id, locked.id)).returning();
      return { status: 200, review: updated };
    });
  } catch (error) {
    if (getPgErrorCode(error) === PG_UNIQUE_VIOLATION) return { status: 409, message: "This video is already recorded for this athlete" };
    throw error;
  }
}

/**
 * One nudge per athlete. No title, summary, cue or name: an inbox is not the place for a child's details.
 * Same rule as report sharing for children: an under-13 athlete (or one with no date of birth) is not messaged at their
 * account; the review is still saved and shown in the app.
 */
export async function notifyAthlete(athleteId: string, organizationId: string, actorId: string): Promise<void> {
  const now = Date.now();
  const last = lastNotifiedAt.get(athleteId);
  if (last !== undefined && now - last < NOTIFY_WINDOW_MS) return; // spam guard: the review is saved, the nudge is not repeated
  for (const [id, at] of lastNotifiedAt) if (now - at >= NOTIFY_WINDOW_MS) lastNotifiedAt.delete(id);
  lastNotifiedAt.set(athleteId, now);
  try {
    const [athlete] = await db.select({ emails: users.emails, birthDate: users.birthDate }).from(users).where(eq(users.id, athleteId)).limit(1);
    if (!athlete || isUnder13OrUnknownDob(athlete.birthDate)) return;

    const [prefs] = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, athleteId)).limit(1);
    const pushOn = (prefs?.pushEnabled ?? true) && (prefs?.pushFormReviews ?? true);
    const emailOn = (prefs?.emailEnabled ?? true) && (prefs?.emailFormReviews ?? true);

    if (emailOn && athlete.emails && athlete.emails.length > 0) {
      try {
        await emailService.sendFormReviewNotification(athlete.emails[0], { viewUrl: `${appUrl()}/my-dashboard` });
      } catch (error) {
        console.error(`Failed to send form review email - Coach: ${actorId}, Athlete: ${athleteId}, Org: ${organizationId}`, error);
      }
    }
    if (pushOn) {
      try {
        const payload: NotificationPayload = {
          type: "form_review",
          title: "New form review",
          body: "Your coach posted a form review",
          url: "/my-dashboard",
        };
        await getPushNotificationService(db).sendToUser(athleteId, payload, organizationId);
      } catch (error) {
        console.error(`Failed to send form review push - Coach: ${actorId}, Athlete: ${athleteId}, Org: ${organizationId}`, error);
      }
    }
  } catch (error) {
    console.error(`Failed to send form review notifications - Coach: ${actorId}, Athlete: ${athleteId}, Org: ${organizationId}`, error);
  }
}
