/** A form review as the run rows need it (AM-FEAT-035): where it sits and what to link to */
export interface PlaceableReview {
  id: string;
  title: string;
  /** null on an image-only review */
  videoUrl: string | null;
  sessionDate: string | null;
  runId: string | null;
  organizationId?: string | null;
  /** AM-FEAT-035: a kinogram is on file; updatedAt changes the image URL after a replace */
  hasImage?: boolean;
  updatedAt?: string;
}

/** What the coach's "Add review" action on a run row pre-fills */
export interface ReviewTarget {
  sessionDate: string;
  runId?: string;
  /** The run's organization: the dialog offers it first (a review in another organization cannot link this run) */
  organizationId?: string;
}

/** What a run card needs to show review links, and (coach only) to add one */
export interface RunReviews {
  reviews: PlaceableReview[];
  onAdd?: (target: ReviewTarget) => void;
  /** Every device run id of the athlete: a review linked to one of them is shown on that run's own card, not repeated elsewhere */
  knownRunIds?: ReadonlySet<string>;
}

export function reviewTarget(sessionDate: string, runId?: string | null, organizationId?: string | null): ReviewTarget {
  return { sessionDate, ...(runId ? { runId } : {}), ...(organizationId ? { organizationId } : {}) };
}

// A session is one organization on one date (the athlete profile loads every organization's rows together)
const sessionKey = (organizationId: string | null | undefined, date: string) => `${organizationId ?? ''}|${date}`;

/**
 * Which run row each review shows on. A review linked to a device run sits on that run. One linked to a session only, or
 * whose run id nobody has (re-import), sits on the newest run of its organization and date. A review whose run exists
 * but is not among `runs` (another card, unit or range) is not repeated here. `runs` is newest first (groupSprintRuns
 * order); a review whose session has no run is not shown.
 */
export function placeReviews<R extends { key: string; date: string; runId?: string; organizationId?: string | null }, P extends PlaceableReview>(
  runs: R[],
  reviews: P[],
  knownRunIds?: ReadonlySet<string>,
): Map<string, P[]> {
  const byRunId = new Map<string, R>();
  const firstOfSession = new Map<string, R>();
  for (const run of runs) {
    if (run.runId && !byRunId.has(run.runId)) byRunId.set(run.runId, run);
    const k = sessionKey(run.organizationId, run.date);
    if (!firstOfSession.has(k)) firstOfSession.set(k, run);
  }
  const placed = new Map<string, P[]>();
  for (const review of reviews) {
    if (!review.sessionDate) continue;
    const linked = review.runId ? byRunId.get(review.runId) : undefined;
    if (review.runId && !linked && knownRunIds?.has(review.runId)) continue;
    const run = linked ?? firstOfSession.get(sessionKey(review.organizationId, review.sessionDate));
    if (!run) continue;
    placed.set(run.key, [...(placed.get(run.key) ?? []), review]);
  }
  return placed;
}
