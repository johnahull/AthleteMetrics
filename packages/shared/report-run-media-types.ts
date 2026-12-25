import type { SprintPhase } from './athlete-form-reviews';

/**
 * A form review the coach opted into the individual report (AM-FEAT-035), slimmed to what a family sees: no summary,
 * drill, author or organization. Public snapshots carry the video items only, with hasImage false.
 */
export interface ReportRunMedia {
  id: string;
  /** The training day the clip shows, YYYY-MM-DD */
  sessionDate: string;
  /** True when the review is linked to one device run, false for a session-only link */
  runLinked: boolean;
  title: string;
  cue: string | null;
  sprintPhase: SprintPhase | null;
  /** The YouTube link; null on an image-only review */
  videoUrl: string | null;
  /** A kinogram is on file (served by GET /api/athlete-form-reviews/:id/image). Every item has a video, an image or both. */
  hasImage: boolean;
  /** ISO time of the last edit; only changes the image address so a replaced kinogram is fetched again */
  updatedAt?: string;
}
