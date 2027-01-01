/**
 * An athlete's session and program data (AM-FEAT-038) for COPPA deletion, COPPA export and profile merge.
 *
 * Every table in schema/tables/training-sessions.ts with an athlete_id must be handled in all three functions.
 * evaluation_refund_checks has none: only the export and the deletion cover it, by the proven address of the family.
 */

import { and, eq, getTableName, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../db';
import {
  athleteSafetyInfo, evaluationRefundChecks, evaluationRequests, programEnrollments, sessionAthleteSettings, sessionBookings, sessionEmailOutbox, sessionHistory,
  sessionSeries, sessionStandingSpots, trainingPrograms, trainingSessions, waiverRecords,
} from '@shared/schema/tables/training-sessions';
import { users } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { endFutureBookings } from './session-booking-service';
import { provenByFamilyOf } from './verified-address';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The athlete's evaluation requests. One from before the account names no athlete. It is theirs when all of this holds,
 * because whoever makes the profile can type any address into it, and the request has an injury answer:
 * - it came from an address the athlete or a parent has proven,
 * - it has the athlete's first name AND birth date (siblings share the address, twins the birth date too),
 * - it went to an organization of the athlete.
 * So call this before the memberships, parent links or verification records of the athlete are deleted.
 * With several accounts of one athlete, each condition may hold on another account: a merge moves only some of these records.
 */
export const requestsOf = (athleteIds: string[]) => or(
  inArray(evaluationRequests.athleteId, athleteIds),
  and(
    isNull(evaluationRequests.athleteId),
    inArray(evaluationRequests.organizationId, db.select({ id: userOrganizations.organizationId }).from(userOrganizations).where(inArray(userOrganizations.userId, athleteIds))),
    provenByFamilyOf(athleteIds, evaluationRequests.contactEmail),
    sql`EXISTS (SELECT 1 FROM users a WHERE a.id IN ${athleteIds}
      AND lower(trim(a.first_name)) = lower(trim(${evaluationRequests.athleteFirstName})) AND a.birth_date = ${evaluationRequests.birthDate})`,
  ),
);

/**
 * The refund notes of the family, in every organization: they hold only the address, which must be proven like above. For
 * a data request only; a coach who deletes an athlete keeps the note about a sibling.
 */
const refundChecksOf = (athleteIds: string[]) => provenByFamilyOf(athleteIds, evaluationRefundChecks.contactEmail);

/** Also before deleting the user row: the foreign key reaches only requests that name the athlete */
export const deleteEvaluationRequests = (tx: Tx, athleteIds: string[]) =>
  tx.delete(evaluationRequests).where(requestsOf(athleteIds)).returning({ id: evaluationRequests.id });

/**
 * Requirement V5, provisional: a deletion request deletes everything, attendance and waiver records included. Whether
 * the organization's retention policy may keep some of it is an open attorney question; the answer changes this function
 * only (deleteAthlete and hardDeleteUser remove the user row, so there the foreign keys cascade, after
 * deleteEvaluationRequests).
 * refundNotes false keeps the refund notes: they hold only the address, so long after the deletion they can be about a sibling.
 * Returns the deleted categories for the audit log.
 */
export async function deleteAthleteSessionData(tx: Tx, athleteIds: string[], { refundNotes = true } = {}): Promise<string[]> {
  // The parent reads the list, and the signed waivers themselves (waiver_submissions) are kept
  const NAMES = new Map<unknown, string>([[waiverRecords, 'coach_marks_that_a_waiver_was_signed']]);
  const categories: string[] = [];
  for (const table of [
    sessionEmailOutbox, sessionHistory, sessionBookings, sessionStandingSpots, programEnrollments,
    sessionAthleteSettings, athleteSafetyInfo, waiverRecords,
  ]) {
    const deleted = await tx.delete(table).where(inArray(table.athleteId, athleteIds)).returning({ id: table.id });
    if (deleted.length > 0) categories.push(`${NAMES.get(table) ?? getTableName(table)} (${deleted.length})`);
  }
  // Before the requests: a confirmed one proves the address
  const refunds = !refundNotes ? [] : await tx.delete(evaluationRefundChecks).where(refundChecksOf(athleteIds)).returning({ id: evaluationRefundChecks.id });
  if (refunds.length > 0) categories.push(`${getTableName(evaluationRefundChecks)} (${refunds.length})`);
  const requests = await deleteEvaluationRequests(tx, athleteIds);
  if (requests.length > 0) categories.push(`${getTableName(evaluationRequests)} (${requests.length})`);
  return categories;
}

export type AthleteSessionExport = Awaited<ReturnType<typeof exportAthleteSessionData>>;

/** Everything held about the athlete in every organization. Only the athlete's own rows: no roster, no counts, no other names. */
export async function exportAthleteSessionData(athleteIds: string[]) {
  const bookings = await db.select({
    id: sessionBookings.id,
    organizationId: sessionBookings.organizationId,
    sessionId: sessionBookings.sessionId,
    sessionName: trainingSessions.name,
    sessionDate: trainingSessions.sessionDate,
    startTime: trainingSessions.startTime,
    endTime: trainingSessions.endTime,
    timeZone: trainingSessions.timeZone,
    sessionStatus: trainingSessions.status,
    attendanceDoneAt: trainingSessions.attendanceDoneAt,
    enrollmentId: sessionBookings.enrollmentId,
    status: sessionBookings.status,
    bookedBy: sessionBookings.bookedBy,
    bookedAt: sessionBookings.bookedAt,
    overrides: sessionBookings.overrides,
    endedAt: sessionBookings.endedAt,
    endedBy: sessionBookings.endedBy,
    endReason: sessionBookings.endReason,
    checkedInAt: sessionBookings.checkedInAt,
    checkedInBy: sessionBookings.checkedInBy,
    reply: sessionBookings.reply,
    replyStartsAt: sessionBookings.replyStartsAt,
    repliedAt: sessionBookings.repliedAt,
  })
    .from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .where(inArray(sessionBookings.athleteId, athleteIds));

  const enrollments = await db.select({
    id: programEnrollments.id,
    organizationId: programEnrollments.organizationId,
    programName: trainingPrograms.name,
    startDate: programEnrollments.startDate,
    endDate: programEnrollments.endDate,
    endedOn: programEnrollments.endedOn,
    endReason: programEnrollments.endReason,
    overrides: programEnrollments.overrides,
    enrolledBy: programEnrollments.enrolledBy,
    createdAt: programEnrollments.createdAt,
  })
    .from(programEnrollments)
    .innerJoin(trainingPrograms, eq(trainingPrograms.id, programEnrollments.programId))
    .where(inArray(programEnrollments.athleteId, athleteIds));

  const weeklyTimes = await db.select({
    id: sessionStandingSpots.id,
    enrollmentId: sessionStandingSpots.enrollmentId,
    dayOfWeek: sessionSeries.dayOfWeek,
    startTime: sessionSeries.startTime,
    endTime: sessionSeries.endTime,
    fromDate: sessionStandingSpots.fromDate,
    toDate: sessionStandingSpots.toDate,
  })
    .from(sessionStandingSpots)
    .innerJoin(sessionSeries, eq(sessionSeries.id, sessionStandingSpots.seriesId))
    .where(inArray(sessionStandingSpots.athleteId, athleteIds));

  // The payload may hold a live cancel link and coach emails name the coach, so neither payload nor recipient is exported.
  // Only the text of a coach's message (E10): nothing else holds it.
  const emails = await db.select({
    id: sessionEmailOutbox.id,
    organizationId: sessionEmailOutbox.organizationId,
    sessionId: sessionEmailOutbox.sessionId,
    kind: sessionEmailOutbox.kind,
    sendAt: sessionEmailOutbox.sendAt,
    sentAt: sessionEmailOutbox.sentAt,
    gaveUpAt: sessionEmailOutbox.gaveUpAt,
    message: sql<string | null>`CASE WHEN ${sessionEmailOutbox.kind} = 'message' THEN ${sessionEmailOutbox.payload}->>'note' END`,
  })
    .from(sessionEmailOutbox)
    .where(inArray(sessionEmailOutbox.athleteId, athleteIds));

  const requests = await db.select({
    id: evaluationRequests.id,
    organizationId: evaluationRequests.organizationId,
    sessionName: trainingSessions.name,
    sessionDate: trainingSessions.sessionDate,
    status: evaluationRequests.status,
    parentFirstName: evaluationRequests.parentFirstName,
    parentLastName: evaluationRequests.parentLastName,
    contactEmail: evaluationRequests.contactEmail,
    contactPhone: evaluationRequests.contactPhone,
    athleteFirstName: evaluationRequests.athleteFirstName,
    athleteLastName: evaluationRequests.athleteLastName,
    birthDate: evaluationRequests.birthDate,
    sport: evaluationRequests.sport,
    injuryAnswer: evaluationRequests.injuryAnswer,
    confirmedAt: evaluationRequests.confirmedAt,
    holdUntil: evaluationRequests.holdUntil,
    payment: evaluationRequests.payment,
    closedAt: evaluationRequests.closedAt,
    createdAt: evaluationRequests.createdAt,
  })
    .from(evaluationRequests)
    .innerJoin(trainingSessions, eq(trainingSessions.id, evaluationRequests.sessionId))
    .where(requestsOf(athleteIds));

  return {
    bookings,
    evaluationRequests: requests,
    evaluationRefundChecks: await db.select().from(evaluationRefundChecks).where(refundChecksOf(athleteIds)),
    enrollments,
    weeklyTimes,
    history: await db.select().from(sessionHistory).where(inArray(sessionHistory.athleteId, athleteIds)),
    settings: await db.select().from(sessionAthleteSettings).where(inArray(sessionAthleteSettings.athleteId, athleteIds)),
    safetyInfo: await db.select().from(athleteSafetyInfo).where(inArray(athleteSafetyInfo.athleteId, athleteIds)),
    // The family reads this, and signedOn and signedByGuardian look like facts about the signature
    waiversNote: 'In a record without a signer name, signedOn is the day a coach marked the signed waiver as on file, not the day it was signed, and signedByGuardian comes from the athlete\'s age known on that day, not from who signed.',
    waivers: await db.select().from(waiverRecords).where(inArray(waiverRecords.athleteId, athleteIds)),
    emails,
  };
}

/**
 * Overlapping enrollments of the two profiles in one program become one: the target's row, a live one if it has a choice.
 * It is live if either was, and runs from the earlier start to the later end, but never into another enrollment of the
 * target. If both ended early, the later end and its reason stay. An open weekly time of the enrollment that ended first
 * gets that end, so joining it to a longer one does not bring it back.
 */
async function foldOverlappingEnrollments(tx: Tx, sourceId: string, targetId: string, inOrganization: SQL): Promise<void> {
  const effectiveEnd = (alias: string) => sql.raw(`COALESCE(${alias}.ended_on, ${alias}.end_date)`);
  for (;;) {
    const [pair] = await tx.execute<{ source: string; target: string }>(sql`
      SELECT s.id AS source, t.id AS target
      FROM program_enrollments s JOIN program_enrollments t ON t.program_id = s.program_id
        AND daterange(t.start_date, ${effectiveEnd('t')}) && daterange(s.start_date, ${effectiveEnd('s')})
      WHERE s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}${inOrganization}
      ORDER BY s.start_date, (t.ended_on IS NULL) DESC, t.start_date LIMIT 1`);
    if (!pair) return;
    const { source, target } = pair;

    await tx.execute(sql`
      UPDATE session_standing_spots p SET to_date = GREATEST(p.from_date, ${effectiveEnd('e')})
      FROM program_enrollments e, program_enrollments o
      WHERE p.enrollment_id = e.id AND p.to_date IS NULL AND ${effectiveEnd('e')} < ${effectiveEnd('o')}
        AND ((e.id = ${source} AND o.id = ${target}) OR (e.id = ${target} AND o.id = ${source}))`);
    // Still both open: they end together, so one row from the earlier date says the same
    await tx.execute(sql`
      UPDATE session_standing_spots t SET from_date = LEAST(t.from_date, s.from_date) FROM session_standing_spots s
      WHERE s.enrollment_id = ${source} AND t.enrollment_id = ${target} AND t.series_id = s.series_id
        AND s.to_date IS NULL AND t.to_date IS NULL`);
    await tx.execute(sql`
      DELETE FROM session_standing_spots s USING session_standing_spots t
      WHERE s.enrollment_id = ${source} AND t.enrollment_id = ${target} AND t.series_id = s.series_id
        AND s.to_date IS NULL AND t.to_date IS NULL`);

    // before_end / after_start: the target's neighbouring enrollments in this program, the limits of the joined range
    await tx.execute(sql`
      WITH joined AS (
        SELECT GREATEST(LEAST(s.start_date, t.start_date), n.before_end) AS start_date,
          LEAST(GREATEST(${effectiveEnd('s')}, ${effectiveEnd('t')}), n.after_start) AS last_day,
          GREATEST(s.end_date, t.end_date) AS planned_end,
          s.ended_on IS NULL OR t.ended_on IS NULL AS live,
          CASE WHEN s.ended_on > t.ended_on THEN s.end_reason ELSE t.end_reason END AS end_reason,
          ARRAY(SELECT DISTINCT unnest(s.overrides || t.overrides)) AS overrides
        FROM program_enrollments s, program_enrollments t, LATERAL (
          SELECT MAX(${effectiveEnd('o')}) FILTER (WHERE o.start_date < t.start_date) AS before_end,
            MIN(o.start_date) FILTER (WHERE o.start_date > t.start_date) AS after_start
          FROM program_enrollments o
          WHERE o.athlete_id = ${targetId} AND o.program_id = t.program_id AND o.id <> t.id AND ${effectiveEnd('o')} > o.start_date
        ) n
        WHERE s.id = ${source} AND t.id = ${target}
      )
      UPDATE program_enrollments e SET
        start_date = j.start_date,
        end_date = CASE WHEN j.live THEN j.last_day ELSE j.planned_end END,
        ended_on = CASE WHEN j.live THEN NULL ELSE j.last_day END,
        end_reason = CASE WHEN j.live THEN NULL ELSE j.end_reason END,
        overrides = j.overrides
      FROM joined j WHERE e.id = ${target}`);

    await tx.update(sessionStandingSpots).set({ enrollmentId: target }).where(eq(sessionStandingSpots.enrollmentId, source));
    await tx.update(sessionBookings).set({ enrollmentId: target }).where(eq(sessionBookings.enrollmentId, source));
    await tx.delete(programEnrollments).where(eq(programEnrollments.id, source));
  }
}

/**
 * Moves the source athlete's rows to the target, in EVERY organization unless one is given. Where a unique rule allows
 * only one row, the target's row stays, takes over what it lacks, and the source's row is dropped. Returns the number of
 * bookings moved. The caller has called lockUsersAndMemberships, so no booking can be in progress.
 */
export async function mergeAthleteSessionData(tx: Tx, sourceId: string, targetId: string, organizationId?: string): Promise<number> {
  const inOrganization = organizationId ? sql` AND s.organization_id = ${organizationId}` : sql``; // s: the source's row
  const ofSource = (table: { athleteId: AnyPgColumn; organizationId: AnyPgColumn }) =>
    and(eq(table.athleteId, sourceId), organizationId ? eq(table.organizationId, organizationId) : undefined);
  // A check-in in progress holds only the booking, so wait for it here
  await tx.select({ id: sessionBookings.id }).from(sessionBookings)
    .where(or(ofSource(sessionBookings), eq(sessionBookings.athleteId, targetId))).orderBy(sessionBookings.id).for('update');
  // Both on the same session: one active booking, attended if either was checked in, with the newer answer
  const sourceAnsweredLater = sql`s.replied_at IS NOT NULL AND (t.replied_at IS NULL OR s.replied_at > t.replied_at)`;
  await tx.execute(sql`
    UPDATE session_bookings t SET
      checked_in_at = COALESCE(t.checked_in_at, s.checked_in_at),
      checked_in_by = CASE WHEN t.checked_in_at IS NULL THEN s.checked_in_by ELSE t.checked_in_by END,
      enrollment_id = COALESCE(t.enrollment_id, s.enrollment_id),
      reply = CASE WHEN ${sourceAnsweredLater} THEN s.reply ELSE t.reply END,
      reply_starts_at = CASE WHEN ${sourceAnsweredLater} THEN s.reply_starts_at ELSE t.reply_starts_at END,
      replied_at = CASE WHEN ${sourceAnsweredLater} THEN s.replied_at ELSE t.replied_at END,
      overrides = ARRAY(SELECT DISTINCT unnest(s.overrides || t.overrides))
    FROM session_bookings s
    WHERE s.session_id = t.session_id AND s.status = 'active' AND t.status = 'active'
      AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}${inOrganization}`);
  await tx.execute(sql`
    DELETE FROM session_bookings s USING session_bookings t
    WHERE s.session_id = t.session_id AND s.status = 'active' AND t.status = 'active'
      AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}${inOrganization}`);
  const moved = await tx.update(sessionBookings).set({ athleteId: targetId })
    .where(ofSource(sessionBookings)).returning({ id: sessionBookings.id });

  await foldOverlappingEnrollments(tx, sourceId, targetId, inOrganization);
  await tx.update(programEnrollments).set({ athleteId: targetId }).where(ofSource(programEnrollments));

  // Enrollments that do not overlap may both have an open spot in one weekly time: an explicit end date means the same.
  // The enrollments already belong to the target here; the spots still name the source, and only they are filtered on it.
  await tx.execute(sql`
    UPDATE session_standing_spots s SET to_date = GREATEST(s.from_date, COALESCE(e.ended_on, e.end_date))
    FROM program_enrollments e
    WHERE e.id = s.enrollment_id AND s.athlete_id = ${sourceId} AND s.to_date IS NULL
      AND EXISTS (SELECT 1 FROM session_standing_spots t WHERE t.athlete_id = ${targetId} AND t.series_id = s.series_id AND t.to_date IS NULL)${inOrganization}`);
  await tx.update(sessionStandingSpots).set({ athleteId: targetId }).where(ofSource(sessionStandingSpots));

  // Paused if either was paused
  await tx.execute(sql`
    UPDATE session_athlete_settings t SET
      paused_at = COALESCE(t.paused_at, s.paused_at),
      paused_by = CASE WHEN t.paused_at IS NULL THEN s.paused_by ELSE t.paused_by END,
      coach_set_group = COALESCE(t.coach_set_group, s.coach_set_group)
    FROM session_athlete_settings s
    WHERE s.organization_id = t.organization_id AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}${inOrganization}`);
  // The contact's name and phone stay together: the source's pair wins only if it has more of the two.
  // updated_at moves past both rows, so saving a form opened before the merge is refused instead of replacing the kept contact.
  const contactParts = (alias: string) => sql.raw(`num_nonnulls(NULLIF(${alias}.emergency_contact_name, ''), NULLIF(${alias}.emergency_contact_phone, ''))`);
  const sourceContactIsFuller = sql`${contactParts('s')} > ${contactParts('t')}`;
  await tx.execute(sql`
    UPDATE athlete_safety_info t SET
      emergency_contact_name = CASE WHEN ${sourceContactIsFuller} THEN s.emergency_contact_name ELSE t.emergency_contact_name END,
      emergency_contact_phone = CASE WHEN ${sourceContactIsFuller} THEN s.emergency_contact_phone ELSE t.emergency_contact_phone END,
      updated_at = GREATEST(t.updated_at, s.updated_at, clock_timestamp()) + INTERVAL '1 millisecond'
    FROM athlete_safety_info s
    WHERE s.organization_id = t.organization_id AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}${inOrganization}`);
  for (const table of [sessionAthleteSettings, athleteSafetyInfo]) {
    await tx.delete(table).where(sql`${ofSource(table)}
      AND ${table.organizationId} IN (SELECT t.organization_id FROM ${table} t WHERE t.athlete_id = ${targetId})`);
  }

  // Settings and safety info too: the delete above dropped only rows the target also had, not those of other organizations
  for (const table of [sessionAthleteSettings, athleteSafetyInfo, waiverRecords, sessionHistory, sessionEmailOutbox, evaluationRequests]) {
    await tx.update(table).set({ athleteId: targetId }).where(ofSource(table));
  }
  // The target keeps its consent status, and without consent there are no future bookings (B5)
  const [target] = await tx.select({ coppaStatus: users.coppaStatus }).from(users).where(eq(users.id, targetId));
  if (target?.coppaStatus === 'consent_revoked') await endFutureBookings(tx, targetId, 'consent_revoked');
  return moved.length;
}
