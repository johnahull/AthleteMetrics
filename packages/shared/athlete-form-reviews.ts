import { z } from "zod";
import { isRealDate } from "./coach-notes";
import { stripControlChars } from "./eval-report-config";

/**
 * Sprint form reviews (AM-FEAT-028): one row per YouTube video per athlete, posted by a coach. Since AM-FEAT-035 a review
 * may instead (or also) carry a kinogram image, uploaded separately after the row is created.
 * The client sends a URL; the server derives videoId and rebuilds the stored URL from it (the client never supplies either).
 */
export const SPRINT_PHASES = ["start", "acceleration", "transition", "max_velocity", "other"] as const;
export const FORM_REVIEW_TITLE_MAX = 120;
export const FORM_REVIEW_CUE_MAX = 200;
export const FORM_REVIEW_DRILL_MAX = 200;
export const FORM_REVIEW_SUMMARY_MAX = 2000;
export const FORM_REVIEW_URL_MAX = 300;
export const FORM_REVIEW_RUN_ID_MAX = 64;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const WATCH_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);

/** The 11-character video id of a YouTube watch / youtu.be / shorts link, or null for anything else (https only, no credentials). */
export function youtubeVideoId(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  let id: string | null = null;
  if (host === "youtu.be") {
    id = url.pathname.slice(1);
  } else if (WATCH_HOSTS.has(host)) {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else if (url.pathname.startsWith("/shorts/")) id = url.pathname.slice("/shorts/".length);
  }
  return id && VIDEO_ID.test(id) ? id : null;
}

export const youtubeCanonicalUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

const text = (max: number) => z.string().transform(stripControlChars).pipe(z.string().min(1).max(max));

/** The editable fields; the MCP tools build their input schemas from these (AM-FEAT-037) */
export const formReviewFields = {
  // AM-FEAT-035: optional, a review may be image-only (a kinogram); null on update removes the video
  videoUrl: z.string().max(FORM_REVIEW_URL_MAX).refine((v) => youtubeVideoId(v) !== null, "Enter a YouTube link (youtube.com or youtu.be)").nullable().optional(),
  title: text(FORM_REVIEW_TITLE_MAX),
  reviewedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, "Invalid date"),
  sprintPhase: z.enum(SPRINT_PHASES).nullable().optional(),
  cue: text(FORM_REVIEW_CUE_MAX).nullable().optional(),
  drill: text(FORM_REVIEW_DRILL_MAX).nullable().optional(),
  summary: text(FORM_REVIEW_SUMMARY_MAX).nullable().optional(),
  eventId: z.string().uuid().nullable().optional(),
  // AM-FEAT-035: the training day the clip shows, and optionally the device run (calculationMetadata.runId, a UUID).
  // Only the bare runId is accepted: client-built run keys (pool|, batch|, row|) change when rows are added.
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, "Invalid date").nullable().optional(),
  runId: z.string().regex(/^[A-Za-z0-9_-]+$/).max(FORM_REVIEW_RUN_ID_MAX).nullable().optional(),
  includeOnReports: z.boolean().optional(),
};

/** A run link only makes sense inside a session; null when the pair is fine. Used by the service, the route and (as a CHECK) the database. */
export function runLinkIssue(v: { sessionDate?: string | null; runId?: string | null }): string | null {
  return v.runId && !v.sessionDate ? "A run link needs a session date" : null;
}

/** A new review needs a video, or withImage: the client creates the row and then uploads the kinogram. null when fine. */
export function videoOrImageIssue(v: { videoUrl?: string | null; withImage?: boolean }): string | null {
  return v.videoUrl || v.withImage === true ? null : "Add a YouTube link or an image";
}

/** Create: organizationId is separate (a review never moves); the release checkbox (it covers kinograms too) must be literally true. */
export const formReviewCreateSchema = z.object({
  ...formReviewFields,
  organizationId: z.string().uuid(),
  mediaReleaseConfirmed: z.literal(true),
  withImage: z.boolean().optional(),
}).strict();

/** Update: any editable field; neither the organization nor the release flag can change. */
export const formReviewUpdateSchema = z.object(formReviewFields).partial().strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export type FormReviewCreateInput = z.infer<typeof formReviewCreateSchema>;
export type SprintPhase = typeof SPRINT_PHASES[number];
