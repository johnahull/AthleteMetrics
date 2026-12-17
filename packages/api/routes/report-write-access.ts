/**
 * Who may share, snapshot or bulk-change a report: a writer (coach / org_admin / site admin) in the report's OWN
 * organization. requireRole('coach') only sees the session's primary organization, and validateOrganizationAccess
 * only checks membership, so neither alone stops an athlete (or a coach of some other organization).
 */
import { eq } from "drizzle-orm";
import { reportShares } from "@shared/schema";
import { db } from "../db";
import { getOrgRole, isMeasurementWriterRole } from "../permissions/measurement-helpers";
import { linkedChildAmong } from "../permissions/parent-middleware";
import { canAccessEvalRow } from "./eval-report-access";

type Viewer = Parameters<typeof getOrgRole>[0];

export async function isOrgWriter(user: Viewer, organizationId: string): Promise<boolean> {
  return isMeasurementWriterRole(await getOrgRole(user, organizationId));
}

type ReportRow = { id: string; reportType: string; organizationId: string; createdBy: string | null };

/**
 * Who may read a report (GET /:id, generate, PDF) and whose data they get. Null means the 404 REPORT_NOT_FOUND.
 * - eval rows: canAccessEvalRow (writers of the row's organization only).
 * - a writer of the report's own organization: full access; the requested athleteId is honored.
 * - otherwise only the report's creator, an athlete it was shared with, or the linked parent of such an athlete.
 *   An individual report is then pinned to that athlete (self or child): the requested athleteId is ignored, so a
 *   shared report never yields a teammate's data. Membership of the organization alone gives nothing.
 * A dismissed share still counts: dismissing hides a report from the athlete's list, it does not revoke it.
 */
export async function resolveReportAccess(
  user: Viewer & { emailVerified?: boolean },
  report: ReportRow,
  requestedAthleteId?: string,
): Promise<{ athleteId?: string } | null> {
  if (!(await canAccessEvalRow(user, report))) return null;
  if (await isOrgWriter(user, report.organizationId)) return { athleteId: requestedAthleteId };

  const pinnedTo = (athleteId: string) => (report.reportType === "team" ? {} : { athleteId });
  if (report.createdBy === user.id) return pinnedTo(user.id);

  const sharedWith = (
    await db.select({ athleteId: reportShares.athleteId }).from(reportShares).where(eq(reportShares.reportId, report.id))
  ).map((s) => s.athleteId);
  if (sharedWith.includes(user.id)) return pinnedTo(user.id);
  const child = await linkedChildAmong(user, sharedWith);
  return child ? pinnedTo(child) : null;
}
