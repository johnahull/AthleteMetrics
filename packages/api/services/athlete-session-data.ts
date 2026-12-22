/**
 * An athlete's session and program data (AM-FEAT-038) for COPPA deletion, COPPA export and profile merge.
 *
 * Every table in schema/tables/training-sessions.ts with an athlete_id must be handled in all three functions.
 */

import { eq, getTableName, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  athleteSafetyInfo, programEnrollments, sessionAthleteSettings, sessionBookings, sessionEmailOutbox, sessionHistory,
  sessionSeries, sessionStandingSpots, trainingPrograms, trainingSessions, waiverRecords,
} from '@shared/schema/tables/training-sessions';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Requirement V5, provisional: a deletion request deletes everything, attendance and waiver records included. Whether
 * the organization's retention policy may keep some of it is an open attorney question; the answer changes this function
 * only (deleteAthlete and hardDeleteUser remove the user row, so there the foreign keys cascade).
 * Returns the deleted categories for the audit log.
 */
export async function deleteAthleteSessionData(tx: Tx, athleteId: string): Promise<string[]> {
  const categories: string[] = [];
  for (const table of [
    sessionEmailOutbox, sessionHistory, sessionBookings, sessionStandingSpots, programEnrollments,
    sessionAthleteSettings, athleteSafetyInfo, waiverRecords,
  ]) {
    const deleted = await tx.delete(table).where(eq(table.athleteId, athleteId)).returning({ id: table.id });
    if (deleted.length > 0) categories.push(`${getTableName(table)} (${deleted.length})`);
  }
  return categories;
}

export type AthleteSessionExport = Awaited<ReturnType<typeof exportAthleteSessionData>>;

/** Everything held about the athlete in every organization. Only the athlete's own rows: no roster, no counts, no other names. */
export async function exportAthleteSessionData(athleteId: string) {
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
  })
    .from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .where(eq(sessionBookings.athleteId, athleteId));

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
    .where(eq(programEnrollments.athleteId, athleteId));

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
    .where(eq(sessionStandingSpots.athleteId, athleteId));

  // The payload may hold a live cancel link and coach emails name the coach, so neither payload nor recipient is exported
  const emails = await db.select({
    id: sessionEmailOutbox.id,
    organizationId: sessionEmailOutbox.organizationId,
    kind: sessionEmailOutbox.kind,
    sendAt: sessionEmailOutbox.sendAt,
    sentAt: sessionEmailOutbox.sentAt,
  })
    .from(sessionEmailOutbox)
    .where(eq(sessionEmailOutbox.athleteId, athleteId));

  return {
    bookings,
    enrollments,
    weeklyTimes,
    history: await db.select().from(sessionHistory).where(eq(sessionHistory.athleteId, athleteId)),
    settings: await db.select().from(sessionAthleteSettings).where(eq(sessionAthleteSettings.athleteId, athleteId)),
    safetyInfo: await db.select().from(athleteSafetyInfo).where(eq(athleteSafetyInfo.athleteId, athleteId)),
    waivers: await db.select().from(waiverRecords).where(eq(waiverRecords.athleteId, athleteId)),
    emails,
  };
}

/**
 * Moves the source athlete's rows to the target in EVERY organization. Where a unique rule allows only one row, the
 * target's row stays, takes over what it lacks, and the source's row is dropped. Returns the number of bookings moved.
 */
export async function mergeAthleteSessionData(tx: Tx, sourceId: string, targetId: string): Promise<number> {
  // Both on the same session: one active booking, attended if either was checked in
  await tx.execute(sql`
    UPDATE session_bookings t SET
      checked_in_at = COALESCE(t.checked_in_at, s.checked_in_at),
      checked_in_by = CASE WHEN t.checked_in_at IS NULL THEN s.checked_in_by ELSE t.checked_in_by END,
      enrollment_id = COALESCE(t.enrollment_id, s.enrollment_id)
    FROM session_bookings s
    WHERE s.session_id = t.session_id AND s.status = 'active' AND t.status = 'active'
      AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}`);
  await tx.execute(sql`
    DELETE FROM session_bookings s USING session_bookings t
    WHERE s.session_id = t.session_id AND s.status = 'active' AND t.status = 'active'
      AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}`);
  const moved = await tx.update(sessionBookings).set({ athleteId: targetId })
    .where(eq(sessionBookings.athleteId, sourceId)).returning({ id: sessionBookings.id });

  // Overlapping enrollments in one program: fold the source's into the target's, bookings and weekly times included
  const overlaps = await tx.execute<{ source: string; target: string }>(sql`
    SELECT DISTINCT ON (s.id) s.id AS source, t.id AS target
    FROM program_enrollments s JOIN program_enrollments t ON t.program_id = s.program_id
      AND daterange(t.start_date, COALESCE(t.ended_on, t.end_date)) && daterange(s.start_date, COALESCE(s.ended_on, s.end_date))
    WHERE s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}
    ORDER BY s.id, t.start_date`);
  for (const { source, target } of overlaps) {
    await tx.execute(sql`
      DELETE FROM session_standing_spots s USING session_standing_spots t
      WHERE s.enrollment_id = ${source} AND t.athlete_id = ${targetId} AND t.series_id = s.series_id
        AND s.to_date IS NULL AND t.to_date IS NULL`);
    await tx.update(sessionStandingSpots).set({ enrollmentId: target }).where(eq(sessionStandingSpots.enrollmentId, source));
    await tx.update(sessionBookings).set({ enrollmentId: target }).where(eq(sessionBookings.enrollmentId, source));
    await tx.delete(programEnrollments).where(eq(programEnrollments.id, source));
  }
  await tx.update(programEnrollments).set({ athleteId: targetId }).where(eq(programEnrollments.athleteId, sourceId));

  // Enrollments that do not overlap may both have an open spot in one weekly time: an explicit end date means the same
  await tx.execute(sql`
    UPDATE session_standing_spots s SET to_date = GREATEST(s.from_date, COALESCE(e.ended_on, e.end_date))
    FROM program_enrollments e
    WHERE e.id = s.enrollment_id AND s.athlete_id = ${sourceId} AND s.to_date IS NULL
      AND EXISTS (SELECT 1 FROM session_standing_spots t WHERE t.athlete_id = ${targetId} AND t.series_id = s.series_id AND t.to_date IS NULL)`);
  await tx.update(sessionStandingSpots).set({ athleteId: targetId }).where(eq(sessionStandingSpots.athleteId, sourceId));

  // Paused if either was paused
  await tx.execute(sql`
    UPDATE session_athlete_settings t SET
      paused_at = COALESCE(t.paused_at, s.paused_at),
      paused_by = CASE WHEN t.paused_at IS NULL THEN s.paused_by ELSE t.paused_by END,
      coach_set_group = COALESCE(t.coach_set_group, s.coach_set_group)
    FROM session_athlete_settings s
    WHERE s.organization_id = t.organization_id AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}`);
  // The contact's name and phone move together; both medical notes are kept
  await tx.execute(sql`
    UPDATE athlete_safety_info t SET
      emergency_contact_name = CASE WHEN t.emergency_contact_name IS NULL AND t.emergency_contact_phone IS NULL THEN s.emergency_contact_name ELSE t.emergency_contact_name END,
      emergency_contact_phone = CASE WHEN t.emergency_contact_name IS NULL AND t.emergency_contact_phone IS NULL THEN s.emergency_contact_phone ELSE t.emergency_contact_phone END,
      medical_notes = CASE WHEN t.medical_notes = s.medical_notes THEN t.medical_notes
        ELSE NULLIF(CONCAT_WS(E'\\n\\n---\\n\\n', NULLIF(t.medical_notes, ''), NULLIF(s.medical_notes, '')), '') END
    FROM athlete_safety_info s
    WHERE s.organization_id = t.organization_id AND s.athlete_id = ${sourceId} AND t.athlete_id = ${targetId}`);
  for (const table of [sessionAthleteSettings, athleteSafetyInfo]) {
    await tx.delete(table).where(sql`${table.athleteId} = ${sourceId}
      AND ${table.organizationId} IN (SELECT t.organization_id FROM ${table} t WHERE t.athlete_id = ${targetId})`);
  }

  for (const table of [sessionAthleteSettings, athleteSafetyInfo, waiverRecords, sessionHistory, sessionEmailOutbox]) {
    await tx.update(table).set({ athleteId: targetId }).where(eq(table.athleteId, sourceId));
  }
  return moved.length;
}
