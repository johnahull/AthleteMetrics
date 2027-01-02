/**
 * Data about an athlete outside the session tables that a profile merge moves besides results, notes and reports: child
 * status, consents, parent links, privacy requests, waivers, sprint profiles and identity. Also which rows a merge moves, for
 * its authority check and its preview. The session tables are in athlete-session-data.ts.
 */

import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { db } from '../db';
import {
  apiTokens, athleteFormReviews, athleteNotes, athleteSafetyInfo, dataDeletionRequests, dataExportRequests, emailVerificationTokens, evaluationRequests, eventInvitations,
  eventRegistrations, events, globalAthletes, invitations, measurements, membershipRequests, notificationHistory, parentalConsents, parentAthleteLinks, parentLinkRequests,
  passwordResetTokens, programEnrollments, reports, reportShares, reportSnapshots, sessionAthleteSettings, sessionBookings, sessionEmailOutbox, sessionHistory,
  sessionStandingSpots, sprintFvProfiles, teams, userAchievements, userTeams, waiverRecords, waiverSubmissions, wellnessRequests, wellnessResponses, wellnessSchedules,
} from '@shared/schema';
import type { User } from '@shared/schema';
import { birthYearProvesAge, COPPA_AGE_THRESHOLD, isUnderAgeOrUnknownDob, MINOR_AGE_THRESHOLD } from '@shared/coppa-utils';
import { EVAL_REPORT_TYPE } from '@shared/eval-report-config';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const UNRESOLVED_CONSENT = ['pending_consent', 'needs_parent_email', 'consent_revoked'];

/**
 * From the birth date, or without one from what the birth year proves. With neither, evidence of a minor on file says under 18
 * (as in isOwnBirthDateLocked), but not under 13. Undefined when nothing decides.
 */
function isUnder(age: number, { birthDate, birthYear, isMinor, coppaStatus, parentEmail }: User): boolean | undefined {
  if (birthDate && !isUnderAgeOrUnknownDob(birthDate, 0)) return isUnderAgeOrUnknownDob(birthDate, age);
  if (birthYear == null) {
    const minorOnRecord = isMinor || coppaStatus !== 'not_applicable' || !!parentEmail?.trim();
    return age >= MINOR_AGE_THRESHOLD && minorOnRecord ? true : undefined;
  }
  if (birthYearProvesAge(birthYear, age)) return false;
  // Not under `age` for certain in the year of that birthday, so undefined then
  return new Date().getFullYear() - birthYear < age ? true : undefined;
}

/** Why these two profiles must not be merged: the merge would hide an unanswered or withdrawn consent, or a child's age */
export function childStatusConflicts(source: User, target: User): string[] {
  const conflicts: string[] = [];
  if (UNRESOLVED_CONSENT.includes(source.coppaStatus) && source.coppaStatus !== target.coppaStatus) {
    conflicts.push('The source profile waits for parental consent, or the consent was withdrawn. Resolve this before merging.');
  }
  const differs = [COPPA_AGE_THRESHOLD, MINOR_AGE_THRESHOLD].some((age) => {
    const under = [isUnder(age, source), isUnder(age, target)];
    return under.includes(true) && under.includes(false);
  });
  if (differs) {
    conflicts.push('The profiles are in different age groups (under 13, 13 to 17, adult). Correct or enter the birth date before merging.');
  }
  // The birth date alone starts no consent process, so the target would be a child under 13 whom no parent was asked about
  const merged = { ...target, ...childStatusFrom(source, target) };
  if (merged.coppaStatus === 'not_applicable' && isUnder(COPPA_AGE_THRESHOLD, merged) && !isUnder(COPPA_AGE_THRESHOLD, target)) {
    conflicts.push('The merge would give the target profile a birth date under 13 without parental consent. Get parental consent first, or merge in the other direction.');
  }
  return conflicts;
}

/** What the target takes over: only what it lacks, and consent only from "not applicable" to "consented" */
export function childStatusFrom(source: User, target: User) {
  const taken: Partial<Pick<User, 'isMinor' | 'birthDate' | 'birthYear' | 'parentEmail' | 'coppaStatus' | 'coppaConsentConfirmedAt' | 'parentConsentId'>> = {};
  if (source.isMinor && !target.isMinor) taken.isMinor = true;
  if (source.parentEmail && !target.parentEmail) taken.parentEmail = source.parentEmail;
  if (!target.birthDate) {
    const sourceYear = source.birthDate ? Number(source.birthDate.slice(0, 4)) : source.birthYear;
    // A date of another year would contradict the year the target has
    if (source.birthDate && (!target.birthYear || target.birthYear === sourceYear)) taken.birthDate = source.birthDate;
    if (sourceYear && !target.birthYear) taken.birthYear = sourceYear;
  }
  if (source.coppaStatus === 'consented' && target.coppaStatus === 'not_applicable') {
    taken.coppaStatus = 'consented';
    taken.coppaConsentConfirmedAt = source.coppaConsentConfirmedAt;
    taken.parentConsentId = source.parentConsentId;
  }
  return taken;
}

/**
 * The first step of a merge, before the user rows are locked: a parent's answer locks the consent and then the user
 * (coppa-service.ts), so the other order would deadlock with it.
 */
export async function lockConsents(tx: Tx, userIds: string[]): Promise<void> {
  await tx.select({ id: parentalConsents.id }).from(parentalConsents)
    .where(inArray(parentalConsents.athleteUserId, userIds)).orderBy(parentalConsents.id).for('update');
}

/** In EVERY organization. `revoked`: the merged profile's consent was withdrawn, so no parent link stays active. */
export async function mergeAthleteIdentityData(tx: Tx, sourceId: string, targetId: string, revoked: boolean) {
  const sprintProfiles = await tx.update(sprintFvProfiles).set({ userId: targetId }).where(eq(sprintFvProfiles.userId, sourceId)).returning({ id: sprintFvProfiles.id });
  await tx.update(notificationHistory).set({ userId: targetId }).where(eq(notificationHistory.userId, sourceId));

  // A link the parent did not answer yet asked about the old profile. Expired, not revoked: that would record a refusal.
  await tx.update(parentalConsents).set({ status: 'expired' }).where(and(eq(parentalConsents.athleteUserId, sourceId), eq(parentalConsents.status, 'pending')));
  const consents = await tx.update(parentalConsents).set({ athleteUserId: targetId }).where(eq(parentalConsents.athleteUserId, sourceId)).returning({ id: parentalConsents.id });

  // Same parent on both: the target's link stays, so one that was ended does not become active again
  // (an unverified parent account keeps both: when it proves one address, it loses the link of the other, see markEmailVerified)
  const sameEmail = sql`lower(trim(s.parent_email)) = lower(trim(t.parent_email))`;
  await tx.execute(sql`
    UPDATE parent_athlete_links t SET parent_user_id = s.parent_user_id FROM parent_athlete_links s
    WHERE s.athlete_user_id = ${sourceId} AND t.athlete_user_id = ${targetId} AND ${sameEmail}
      AND t.parent_user_id IS NULL AND s.is_active AND t.is_active`);
  await tx.execute(sql`
    DELETE FROM parent_athlete_links s USING parent_athlete_links t
    WHERE s.athlete_user_id = ${sourceId} AND t.athlete_user_id = ${targetId}
      AND (${sameEmail} OR (s.parent_user_id = t.parent_user_id AND (NOT t.is_active OR (s.is_active AND
        EXISTS (SELECT 1 FROM users p WHERE p.id = s.parent_user_id AND p.is_email_verified)))))`);
  const parentLinks = await tx.update(parentAthleteLinks).set({ athleteUserId: targetId, ...(revoked && { isActive: false }) })
    .where(eq(parentAthleteLinks.athleteUserId, sourceId)).returning({ id: parentAthleteLinks.id });
  await tx.execute(sql`
    DELETE FROM parent_link_requests s USING parent_link_requests t
    WHERE s.athlete_user_id = ${sourceId} AND t.athlete_user_id = ${targetId} AND s.parent_user_id = t.parent_user_id
      AND s.status = 'pending' AND t.status = 'pending'`);
  const waivers = await tx.update(waiverSubmissions).set({ athleteUserId: targetId }).where(eq(waiverSubmissions.athleteUserId, sourceId)).returning({ id: waiverSubmissions.id });
  for (const table of [parentLinkRequests, dataDeletionRequests, dataExportRequests]) {
    await tx.update(table).set({ athleteUserId: targetId }).where(eq(table.athleteUserId, sourceId));
  }

  // For staff, accepted_by says who accepted
  await tx.update(invitations).set({ playerId: targetId }).where(eq(invitations.playerId, sourceId));
  await tx.update(invitations).set({ acceptedBy: targetId }).where(and(eq(invitations.acceptedBy, sourceId), eq(invitations.role, 'athlete')));

  // The merge keeps one link, so the creator is what still leads from the target to the source's own global athlete
  await tx.update(globalAthletes).set({ createdBy: targetId }).where(eq(globalAthletes.createdBy, sourceId));

  // Also a redeemed verification: the proof of an address does not go to another account, which must verify it itself
  for (const table of [emailVerificationTokens, passwordResetTokens, apiTokens]) {
    await tx.delete(table).where(eq(table.userId, sourceId));
  }

  // Older individual reports name their athletes in config.athleteIds
  const listed = sql`${reports.config}->'athleteIds'`;
  await tx.update(reports)
    .set({
      config: sql`jsonb_set(${reports.config}, '{athleteIds}', CASE WHEN ${listed} @> jsonb_build_array(${targetId}::text)
        THEN (${listed}) - ${sourceId}::text ELSE replace((${listed})::text, ${sourceId}, ${targetId})::jsonb END)`,
    })
    .where(sql`${listed} @> jsonb_build_array(${sourceId}::text)`);

  // The frozen copy of a team report keeps its names and results. Only the id changes, by which a privacy deletion finds it.
  // Replacing in the text is safe: an id is a full UUID, so it is never part of another value.
  await tx.update(reportSnapshots)
    .set({ snapshotData: sql`replace(${reportSnapshots.snapshotData}::text, ${sourceId}, ${targetId})::jsonb` })
    .where(and(
      inArray(reportSnapshots.reportId, tx.select({ id: reports.id }).from(reports).where(eq(reports.reportType, 'team'))),
      sql`strpos(${reportSnapshots.snapshotData}::text, ${sourceId}) > 0`,
    ));

  return {
    sprintProfilesTransferred: sprintProfiles.length,
    parentLinksTransferred: parentLinks.length,
    parentalConsentsTransferred: consents.length,
    waiverSubmissionsTransferred: waivers.length,
  };
}

interface Place {
  /** Shown in the preview; the places without one have their own field there, or are only a trace of another row */
  label?: string;
  rows: (userId: string) => SQL;
}

const rowsIn = (from: PgTable | SQL, organization: AnyPgColumn, where: SQL) => sql`SELECT ${organization}::text AS organization_id FROM ${from} WHERE ${where}`;
const of = (person: AnyPgColumn, organization: AnyPgColumn, label?: string): Place =>
  ({ label, rows: (userId) => rowsIn(person.table as PgTable, organization, sql`${person} = ${userId}`) });
/** Older reports name their athletes in config.athleteIds */
const listsAthlete = (userId: string) => sql`${reports.config}->'athleteIds' @> jsonb_build_array(${userId}::text)`;
const reportsOf = (type: string, label: string): Place =>
  ({ label, rows: (userId) => rowsIn(reports, reports.organizationId, sql`${reports.reportType} = ${type} AND (${reports.config}->>'athleteId' = ${userId} OR ${listsAthlete(userId)})`) });
const ofEvent = (table: typeof eventRegistrations | typeof eventInvitations): Place =>
  ({ rows: (userId) => rowsIn(sql`${table} JOIN ${events} ON ${events.id} = ${table.eventId}`, events.organizationId, sql`${table.userId} = ${userId}`) });
const targetedBy = (table: typeof wellnessRequests | typeof wellnessSchedules): Place =>
  ({ rows: (userId) => rowsIn(table, table.organizationId, sql`${userId}::text = ANY(${table.targetAthleteIds})`) });

/** Everything a merge moves that belongs to an organization, plus the waivers, which the preview counts */
const MOVED: Place[] = [
  of(measurements.userId, measurements.organizationId),
  of(userAchievements.userId, userAchievements.organizationId),
  of(wellnessResponses.userId, wellnessResponses.organizationId),
  { rows: (userId) => rowsIn(sql`${userTeams} JOIN ${teams} ON ${teams.id} = ${userTeams.teamId}`, teams.organizationId, sql`${userTeams.userId} = ${userId}`) },
  ofEvent(eventRegistrations),
  ofEvent(eventInvitations),
  targetedBy(wellnessRequests),
  targetedBy(wellnessSchedules),
  reportsOf('individual', 'Individual reports'),
  reportsOf(EVAL_REPORT_TYPE, 'Evaluation reports'),
  { rows: (userId) => rowsIn(reports, reports.organizationId, listsAthlete(userId)) },
  {
    label: 'Public team report copies',
    rows: (userId) => rowsIn(sql`${reportSnapshots} JOIN ${reports} ON ${reports.id} = ${reportSnapshots.reportId}`, reports.organizationId,
      sql`${reports.reportType} = 'team' AND strpos(${reportSnapshots.snapshotData}::text, ${userId}) > 0`),
  },
  of(reportShares.athleteId, reportShares.organizationId, 'Shared reports'),
  of(athleteNotes.athleteId, athleteNotes.organizationId, 'Coaching notes'),
  of(athleteFormReviews.athleteId, athleteFormReviews.organizationId, 'Form reviews'),
  of(sprintFvProfiles.userId, sprintFvProfiles.organizationId, 'Sprint profiles'),
  of(sessionBookings.athleteId, sessionBookings.organizationId, 'Session bookings'),
  of(programEnrollments.athleteId, programEnrollments.organizationId, 'Program enrollments'),
  of(waiverRecords.athleteId, waiverRecords.organizationId, 'Waiver records'),
  { label: 'Waiver submissions', rows: (userId) => sql`SELECT NULL::text AS organization_id FROM ${waiverSubmissions} WHERE ${waiverSubmissions.athleteUserId} = ${userId}` },
  of(evaluationRequests.athleteId, evaluationRequests.organizationId, 'Evaluation requests'),
  of(membershipRequests.userId, membershipRequests.organizationId, 'Membership requests'),
  of(invitations.playerId, invitations.organizationId, 'Invitations'),
  { rows: (userId) => rowsIn(invitations, invitations.organizationId, sql`${invitations.acceptedBy} = ${userId} AND ${invitations.role} = 'athlete'`) },
  of(parentAthleteLinks.athleteUserId, parentAthleteLinks.organizationId, 'Parent links'),
  of(parentLinkRequests.athleteUserId, parentLinkRequests.organizationId, 'Parent link requests'),
  of(parentalConsents.athleteUserId, parentalConsents.organizationId, 'Parental consent records'),
  of(sessionStandingSpots.athleteId, sessionStandingSpots.organizationId),
  of(sessionAthleteSettings.athleteId, sessionAthleteSettings.organizationId),
  of(athleteSafetyInfo.athleteId, athleteSafetyInfo.organizationId),
  of(sessionHistory.athleteId, sessionHistory.organizationId),
  of(sessionEmailOutbox.athleteId, sessionEmailOutbox.organizationId),
  of(notificationHistory.userId, notificationHistory.orgId),
];

/** The organizations of the rows a merge would move away from this profile, and how many rows there are per label */
export async function rowsToMove(executor: Pick<typeof db, 'execute'>, userId: string): Promise<{ organizationIds: string[]; counts: Map<string, number> }> {
  const found = await executor.execute<{ label: string; organization_id: string | null; count: number }>(sql`
    SELECT label, organization_id, count(*)::int AS count
    FROM (${sql.join(MOVED.map(({ label, rows }) => sql`SELECT ${label ?? ''}::text AS label, moved.organization_id FROM (${rows(userId)}) moved`), sql` UNION ALL `)}) places
    GROUP BY label, organization_id`);
  const counts = new Map(MOVED.flatMap(({ label }): [string, number][] => (label ? [[label, 0]] : [])));
  const organizationIds = new Set<string>();
  for (const { label, organization_id, count } of found) {
    if (organization_id) organizationIds.add(organization_id);
    if (label) counts.set(label, (counts.get(label) ?? 0) + count);
  }
  return { organizationIds: [...organizationIds], counts };
}
