/** A form review as the run rows need it (AM-FEAT-035): where it sits and what to link to */
export interface PlaceableReview {
  id: string;
  title: string;
  videoUrl: string;
  sessionDate: string | null;
  runId: string | null;
}

/** What the coach's "Add review" action on a run row pre-fills */
export interface ReviewTarget {
  sessionDate: string;
  runId?: string;
}

/** What a run card needs to show review links, and (coach only) to add one */
export interface RunReviews {
  reviews: PlaceableReview[];
  onAdd?: (target: ReviewTarget) => void;
}

/**
 * Which run row each review shows on. A review linked to a device run sits on that run; one linked to a session only,
 * or whose run is not among `runs` (re-import, other range), sits on the newest run of its session date.
 * `runs` is newest first (groupSprintRuns order); a review whose date has no run is not shown.
 */
export function placeReviews<R extends { key: string; date: string; runId?: string }, P extends PlaceableReview>(
  runs: R[],
  reviews: P[],
): Map<string, P[]> {
  const byRunId = new Map<string, R>();
  const firstOfDate = new Map<string, R>();
  for (const run of runs) {
    if (run.runId && !byRunId.has(run.runId)) byRunId.set(run.runId, run);
    if (!firstOfDate.has(run.date)) firstOfDate.set(run.date, run);
  }
  const placed = new Map<string, P[]>();
  for (const review of reviews) {
    if (!review.sessionDate) continue;
    const run = (review.runId && byRunId.get(review.runId)) || firstOfDate.get(review.sessionDate);
    if (!run) continue;
    placed.set(run.key, [...(placed.get(run.key) ?? []), review]);
  }
  return placed;
}
