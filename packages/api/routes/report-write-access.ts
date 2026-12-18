/**
 * Who may share, snapshot or bulk-change a report: a writer (coach / org_admin / site admin) in the report's OWN
 * organization. requireRole('coach') only sees the session's primary organization, and validateOrganizationAccess
 * only checks membership, so neither alone stops an athlete (or a coach of some other organization).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { reports, reportShares, userOrganizations } from "@shared/schema";
import { db } from "../db";
import { getOrgRole, isMeasurementWriterRole } from "../permissions/measurement-helpers";
import { linkedChildAmong } from "../permissions/parent-middleware";
import { canAccessEvalRow } from "./eval-report-access";

type Viewer = Parameters<typeof getOrgRole>[0];

export async function isOrgWriter(user: Viewer, organizationId: string): Promise<boolean> {
  return isMeasurementWriterRole(await getOrgRole(user, organizationId));
}

type ReportRow = { id: string; reportType: string; organizationId: string; createdBy: string | null; config: unknown };

/**
 * Who may read a report (GET /:id, generate, PDF) and whose data they get. Null means the 404 REPORT_NOT_FOUND.
 * - eval rows: canAccessEvalRow (writers of the row's organization only).
 * - a writer of the report's own organization: full access; the requested athleteId is honored.
 * - otherwise only the creator of an individual report about themselves, an athlete it was shared with, or the linked parent of such an athlete.
 *   An individual report is then pinned to that athlete (self or child): the requested athleteId is ignored, so a
 *   shared report never yields a teammate's data. Membership of the organization alone gives nothing.
 * Creator and share access last only while that athlete (self or child) is still a member of the report's
 * organization: shares are not deleted when a membership ends.
 * A dismissed share still counts (dismissing hides a report from the athlete's list, it does not revoke it), and an
 * archived report stays readable for its recipients.
 * A writer naming an athlete outside the report's organization gets { error } (400), never that user's data, unless
 * it is the individual report's own configured athlete (an old report about an athlete who has since left).
 * Team reports ignore the athleteId.
 */
export async function resolveReportAccess(
  user: Viewer & { emailVerified?: boolean },
  report: ReportRow,
  requestedAthleteId?: string,
): Promise<{ athleteId?: string } | { error: string } | null> {
  if (!(await canAccessEvalRow(user, report))) return null;
  if (await isOrgWriter(user, report.organizationId)) {
    if (
      report.reportType === "individual" &&
      requestedAthleteId &&
      requestedAthleteId !== configuredAthlete(report.config) &&
      (await membersOf(report.organizationId, [requestedAthleteId])).length === 0
    ) {
      return { error: "Athlete is not in this organization" };
    }
    return { athleteId: requestedAthleteId };
  }

  const pinnedTo = (athleteId: string) => (report.reportType === "team" ? {} : { athleteId });
  const userIsMember = async () => (await membersOf(report.organizationId, [user.id])).length > 0;
  if (isOwnSelfReport(user.id, report) && (await userIsMember())) {
    return pinnedTo(user.id);
  }

  const sharedWith = (
    await db.select({ athleteId: reportShares.athleteId }).from(reportShares).where(eq(reportShares.reportId, report.id))
  ).map((s) => s.athleteId);
  const currentMembers = await membersOf(report.organizationId, sharedWith);
  if (currentMembers.includes(user.id)) return pinnedTo(user.id);
  const child = await linkedChildAmong(user, currentMembers);
  return child ? pinnedTo(child) : null;
}

/** Created by this user as an individual report about themselves: the only report a non-writer creator keeps. */
export function isOwnSelfReport(userId: string, report: Pick<ReportRow, "reportType" | "createdBy" | "config">): boolean {
  return report.createdBy === userId && report.reportType === "individual" && configuredAthlete(report.config) === userId;
}

/** The athlete an individual report was created for: config.athleteId, or the only entry of config.athleteIds. */
export function configuredAthlete(config: unknown): string | undefined {
  const { athleteId, athleteIds } = (config ?? {}) as { athleteId?: string; athleteIds?: string[] };
  return athleteId ?? (athleteIds?.length === 1 ? athleteIds[0] : undefined);
}

/**
 * WHERE condition for a query over reportShares joined to reports: the share's athlete is still a member of the
 * report's organization. EXISTS, not a join: user_organizations has no unique (user, organization) constraint, so a
 * join could list a share twice.
 */
export const shareAthleteIsMember = sql`exists (select 1 from ${userOrganizations} where ${userOrganizations.userId} = ${reportShares.athleteId} and ${userOrganizations.organizationId} = ${reports.organizationId})`;

/** Those of userIds who are members of the organization (any role). */
async function membersOf(organizationId: string, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await db
    .select({ userId: userOrganizations.userId })
    .from(userOrganizations)
    .where(and(eq(userOrganizations.organizationId, organizationId), inArray(userOrganizations.userId, userIds)));
  return rows.map((row) => row.userId);
}
