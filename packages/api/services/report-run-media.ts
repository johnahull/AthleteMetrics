import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { db } from '../db';
import { athleteFormReviews } from '@shared/schema';
import type { ReportRunMedia } from '@shared/report-run-media-types';

/** Most reviews one report carries: the section is read by a family, and the PDF capture takes at most 60 images */
export const REPORT_RUN_MEDIA_CAP = 12;

/**
 * The athlete's form reviews of one organization that the coach opted into reports (include_on_reports) and whose session
 * date is in the window, newest first. The media release is required to create any review, so it is not re-checked here.
 */
export async function loadReportRunMedia(athleteId: string, organizationId: string, startDate: string, endDate: string): Promise<ReportRunMedia[]> {
  const rows = await db
    .select({
      id: athleteFormReviews.id,
      sessionDate: athleteFormReviews.sessionDate,
      runId: athleteFormReviews.runId,
      title: athleteFormReviews.title,
      cue: athleteFormReviews.cue,
      sprintPhase: athleteFormReviews.sprintPhase,
      videoUrl: athleteFormReviews.videoUrl,
    })
    .from(athleteFormReviews)
    .where(and(
      eq(athleteFormReviews.athleteId, athleteId),
      eq(athleteFormReviews.organizationId, organizationId),
      eq(athleteFormReviews.includeOnReports, true),
      gte(athleteFormReviews.sessionDate, startDate),
      lte(athleteFormReviews.sessionDate, endDate),
    ))
    .orderBy(desc(athleteFormReviews.sessionDate), desc(athleteFormReviews.createdAt))
    .limit(REPORT_RUN_MEDIA_CAP);
  return rows.map(r => ({
    id: r.id,
    sessionDate: r.sessionDate!, // the range filter above excludes null
    runLinked: r.runId !== null,
    title: r.title,
    cue: r.cue,
    sprintPhase: r.sprintPhase,
    videoUrl: r.videoUrl,
  }));
}
