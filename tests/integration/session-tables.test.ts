/**
 * Integration tests: session and program tables (AM-FEAT-038 PR 4).
 *
 * The database constraints, and what happens to an athlete's session data on COPPA export, COPPA deletion, profile
 * merge and athlete / user / organization delete.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import { and, eq, getTableName, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  athleteSafetyInfo, auditLogs, coppaAuditLog, dataDeletionRequests, emailVerificationTokens, evaluationRefundChecks, evaluationRequests, organizations, parentAthleteLinks, parentalConsents, programEnrollments, sessionAthleteSettings,
  sessionBookings, sessionEmailOutbox, sessionHistory, sessionLocations, sessionSeries, sessionStandingSpots,
  trainingPrograms, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import * as sessionTables from '@shared/schema/tables/training-sessions';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { CoppaExportService } from '../../packages/api/services/coppa-export-service';
import { exportAthleteSessionData } from '../../packages/api/services/athlete-session-data';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {},
  EmailService: vi.fn().mockImplementation(function () { return {
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  }; }),
}));

const PREFIX = 'sesstbl_';
const uid = () => crypto.randomBytes(5).toString('hex');
const userIds: string[] = [];
const orgIds: string[] = [];
let orgA: string;
let orgB: string;
let coach: string;
let siteAdmin: string;

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const name = `${PREFIX}${tag}_${uid()}`;
  const [row] = await db.insert(users).values({
    username: name, emails: [`${name}@example.com`], password: 'x', firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    birthDate: '2016-03-01', ...extra,
  } as any).returning({ id: users.id });
  userIds.push(row.id);
  return row.id;
};
const mkOrg = async () => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${uid()}` } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role = 'athlete') =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);

const mkLocation = async (organizationId: string) =>
  (await db.insert(sessionLocations).values({ organizationId, publicArea: 'Austin', address: '1 Track Rd' }).returning())[0];
const mkSession = async (organizationId: string, extra: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({
    organizationId, name: 'Acceleration', levels: ['middle_school', 'high_school'], locationId: (await mkLocation(organizationId)).id,
    sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', spots: 6, bookingMode: 'open', ...extra,
  } as any).returning())[0];
const mkProgram = async (organizationId: string) => {
  const [program] = await db.insert(trainingPrograms).values({ organizationId, name: '8-Week', weeks: 8, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
  const [series] = await db.insert(sessionSeries).values({
    organizationId, programId: program.id, dayOfWeek: 2, startTime: '17:00', endTime: '18:00', locationId: (await mkLocation(organizationId)).id, spots: 2,
  }).returning();
  return { program, series };
};
const programSession = (organizationId: string, p: Awaited<ReturnType<typeof mkProgram>>, extra: Record<string, unknown> = {}) =>
  mkSession(organizationId, { programId: p.program.id, seriesId: p.series.id, seriesWeek: '2027-01-04', bookingMode: 'coach_assigned', ...extra });
const enroll = async (organizationId: string, p: Awaited<ReturnType<typeof mkProgram>>, athleteId: string, extra: Record<string, unknown> = {}) => {
  const [enrollment] = await db.insert(programEnrollments).values({
    organizationId, programId: p.program.id, athleteId, startDate: '2027-01-04', endDate: '2027-03-01', enrolledBy: coach, ...extra,
  } as any).returning();
  const [spot] = await db.insert(sessionStandingSpots).values({
    organizationId, enrollmentId: enrollment.id, seriesId: p.series.id, athleteId, fromDate: '2027-01-04',
  }).returning();
  return { enrollment, spot };
};
const book = async (organizationId: string, sessionId: string, athleteId: string, extra: Record<string, unknown> = {}) =>
  (await db.insert(sessionBookings).values({ organizationId, sessionId, athleteId, bookedBy: coach, ...extra } as any).returning())[0];

/** One row in every table that names an athlete */
const ATHLETE_TABLES = {
  session_bookings: sessionBookings, program_enrollments: programEnrollments, session_standing_spots: sessionStandingSpots,
  session_history: sessionHistory, session_athlete_settings: sessionAthleteSettings, athlete_safety_info: athleteSafetyInfo,
  waiver_records: waiverRecords, session_email_outbox: sessionEmailOutbox, evaluation_requests: evaluationRequests,
};
const askEvaluation = async (organizationId: string, sessionId: string, extra: Record<string, unknown> = {}) =>
  (await db.insert(evaluationRequests).values({
    organizationId, sessionId, status: 'booked', confirmedAt: new Date(), parentFirstName: 'Pat', parentLastName: 'Lee', contactEmail: `${PREFIX}${uid()}@example.com`, contactPhone: '555-0100',
    athleteFirstName: 'Test', athleteLastName: 'Kid', birthDate: '2016-03-01', sport: 'Soccer', injuryAnswer: 'yes', confirmTokenHash: `HASH-${uid()}`, ...extra,
  } as any).returning())[0];
const seedAll = async (organizationId: string, athleteId: string) => {
  const p = await mkProgram(organizationId);
  const session = await programSession(organizationId, p);
  const { enrollment, spot } = await enroll(organizationId, p, athleteId);
  const booking = await book(organizationId, session.id, athleteId, { enrollmentId: enrollment.id, checkedInAt: new Date(), checkedInBy: coach });
  await db.insert(sessionHistory).values({
    organizationId, entityType: 'booking', entityId: booking.id, athleteId, sessionId: session.id, action: 'checked_in',
    actorType: 'coach', actorId: coach, earlierValues: { checkedInAt: null },
  });
  await db.insert(sessionAthleteSettings).values({ organizationId, athleteId, pausedAt: new Date(), pausedBy: coach, coachSetGroup: 'youth' });
  await db.insert(athleteSafetyInfo).values({
    organizationId, athleteId, emergencyContactName: 'Pat', emergencyContactPhone: '555-0100',
  });
  await db.insert(waiverRecords).values({
    organizationId, athleteId, signerName: 'Pat', signedOn: '2027-01-02', waiverVersion: 1, copyLocation: 'Drive', markedBy: coach,
  });
  await db.insert(sessionEmailOutbox).values({
    organizationId, athleteId, recipientEmail: 'pat@example.com', kind: 'booking_confirmed', payload: { cancelToken: 'SECRET-TOKEN' },
    sendAt: new Date(), dedupeKey: `${PREFIX}${uid()}`,
  });
  const evaluation = await askEvaluation(organizationId, session.id, { athleteId });
  return { p, session, enrollment, spot, booking, evaluation };
};
const countAll = async (athleteId: string) =>
  Object.fromEntries(await Promise.all(Object.entries(ATHLETE_TABLES).map(async ([name, t]) =>
    [name, (await db.select({ id: t.id }).from(t).where(eq(t.athleteId, athleteId))).length])));
const each = (n: number) => Object.fromEntries(Object.keys(ATHLETE_TABLES).map((k) => [k, n]));

const violates = (constraint: string) => expect.objectContaining({ cause: expect.objectContaining({ constraint_name: constraint }) });

beforeAll(async () => {
  orgA = await mkOrg();
  orgB = await mkOrg();
  coach = await mkUser('coach', { birthDate: '1985-01-01' });
  siteAdmin = await mkUser('admin', { birthDate: '1980-01-01', isSiteAdmin: true });
  await join(coach, orgA, 'coach');
});

afterAll(async () => {
  await db.delete(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, userIds));
  await db.delete(dataDeletionRequests).where(inArray(dataDeletionRequests.athleteUserId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, [siteAdmin]));
  await purgeTestRows({ userIds, orgIds });
});

describe('training_sessions', () => {
  it('derives the instants from the local date, time and time zone, across the daylight-saving change', async () => {
    const winter = await mkSession(orgA);
    expect(winter.startsAt?.toISOString()).toBe('2027-01-05T23:00:00.000Z');
    expect(winter.endsAt?.toISOString()).toBe('2027-01-06T00:00:00.000Z');
    const changeSunday = await mkSession(orgA, { sessionDate: '2027-03-14', startTime: '07:00', endTime: '08:00' });
    expect(changeSunday.startsAt?.toISOString()).toBe('2027-03-14T12:00:00.000Z');
  });

  it.each([
    ['ends before it starts', { endTime: '16:00' }, 'training_sessions_time_order'],
    ['ends when it starts', { endTime: '17:00' }, 'training_sessions_time_order'],
    ['no spots', { spots: 0 }, 'training_sessions_spots_positive'],
    ['hidden but open', { hidden: true }, 'training_sessions_hidden_is_assigned'],
    ['an unknown level', { levels: ['adult', 'all'] }, 'training_sessions_levels_valid'],
    ['no level', { levels: [] }, 'training_sessions_levels_valid'],
    ['hidden but by request', { hidden: true, bookingMode: 'request' }, 'training_sessions_hidden_is_assigned'],
    ['an unknown booking mode', { bookingMode: 'invite' }, 'training_sessions_booking_mode_valid'],
    ['cancelled without a time', { status: 'cancelled' }, 'training_sessions_cancelled_at'],
  ])('refuses a session that is/has %s', async (_label, extra, constraint) => {
    await expect(mkSession(orgA, extra)).rejects.toEqual(violates(constraint));
  });

  it('keeps program sessions coach-assigned and creates each weekly time once per week, even after a cancellation', async () => {
    const p = await mkProgram(orgA);
    await expect(programSession(orgA, p, { bookingMode: 'open' })).rejects.toEqual(violates('training_sessions_program_is_assigned'));
    await expect(programSession(orgA, p, { seriesWeek: null })).rejects.toEqual(violates('training_sessions_series_week_pair'));
    const first = await programSession(orgA, p, { status: 'cancelled', cancelledAt: new Date() });
    await expect(programSession(orgA, p)).rejects.toEqual(violates('training_sessions_series_week_uniq'));
    await programSession(orgA, p, { seriesWeek: '2027-01-11', sessionDate: '2027-01-12' });
    // A make-up belongs to the program but to no weekly time
    const makeUp = await programSession(orgA, p, { seriesId: null, seriesWeek: null, makeupForSessionId: first.id, sessionDate: '2027-01-07' });
    expect(makeUp.makeupForSessionId).toBe(first.id);
    await expect(programSession(orgA, p, { seriesId: null, seriesWeek: null, makeupForSessionId: first.id, sessionDate: '2027-01-08' }))
      .rejects.toEqual(violates('training_sessions_makeup_uniq'));
  });

  it('keys a program date by the Monday of its week', async () => {
    const p = await mkProgram(orgA);
    await expect(programSession(orgA, p, { seriesWeek: '2027-01-05' })).rejects.toEqual(violates('training_sessions_series_week_monday'));
  });
});

describe('session_bookings', () => {
  it('allows one active booking per session and athlete, and a new row after a cancellation', async () => {
    const athlete = await mkUser('book');
    const session = await mkSession(orgA);
    const first = await book(orgA, session.id, athlete);
    expect(first.status).toBe('active');
    await expect(book(orgA, session.id, athlete)).rejects.toEqual(violates('session_bookings_one_active_uniq'));
    await db.update(sessionBookings).set({ status: 'ended', endedAt: new Date(), endReason: 'cancelled_by_family' }).where(eq(sessionBookings.id, first.id));
    await book(orgA, session.id, athlete);
    expect(await db.select().from(sessionBookings).where(eq(sessionBookings.athleteId, athlete))).toHaveLength(2);
  });

  it('an ended booking always has a time and a reason, and an active one has neither', async () => {
    const athlete = await mkUser('ended');
    const session = await mkSession(orgA);
    for (const extra of [{ status: 'ended' }, { status: 'ended', endedAt: new Date() }, { endReason: 'removed_by_coach' }, { endedAt: new Date() }]) {
      await expect(book(orgA, session.id, athlete, extra)).rejects.toEqual(violates('session_bookings_ended_complete'));
    }
    await expect(book(orgA, session.id, athlete, { overrides: ['age_group'] })).rejects.toEqual(violates('session_bookings_overrides_valid'));
    await book(orgA, session.id, athlete, { overrides: ['over_capacity', 'paused'] });
    await book(orgA, session.id, athlete, { status: 'ended', endedAt: new Date(), endReason: 'times_changed' });
  });

  it('a session that was ever booked cannot be deleted', async () => {
    const session = await mkSession(orgA);
    await book(orgA, session.id, await mkUser('keep'), { status: 'ended', endedAt: new Date(), endReason: 'removed_by_coach' });
    await expect(db.delete(trainingSessions).where(eq(trainingSessions.id, session.id))).rejects.toThrow();
  });
});

describe('programs', () => {
  it('a weekly time changed from a chosen week is a new row that replaces the old one from that date', async () => {
    const { series: { id: oldId, createdAt: _c, updatedAt: _u, ...old } } = await mkProgram(orgA);
    const change = (extra: Record<string, unknown>) => db.insert(sessionSeries).values({ ...old, startTime: '18:00', endTime: '19:00', ...extra } as any).returning();
    const [next] = await change({ startsOn: '2027-01-25', replacesSeriesId: oldId });
    expect(next).toMatchObject({ startsOn: '2027-01-25', replacesSeriesId: oldId });
    await expect(change({ replacesSeriesId: oldId })).rejects.toEqual(violates('session_series_replacement_has_start'));
    await expect(change({ startsOn: '2027-01-25', endsOn: '2027-01-18' })).rejects.toEqual(violates('session_series_date_order'));
    await db.delete(trainingPrograms).where(eq(trainingPrograms.id, old.programId)); // the chain does not block the cascade
  });

  it('allows one open standing spot per athlete and weekly time', async () => {
    const athlete = await mkUser('spot');
    const p = await mkProgram(orgA);
    const { spot } = await enroll(orgA, p, athlete);
    const renew = () => enroll(orgA, p, athlete, { startDate: '2027-03-01', endDate: '2027-04-26' });
    await expect(renew()).rejects.toEqual(violates('session_standing_spots_one_open_uniq'));
    await db.delete(programEnrollments).where(and(eq(programEnrollments.athleteId, athlete), eq(programEnrollments.startDate, '2027-03-01')));
    await db.update(sessionStandingSpots).set({ toDate: '2027-03-01' }).where(eq(sessionStandingSpots.id, spot.id));
    await renew();
  });

  it('refuses impossible dates and an end without a reason', async () => {
    const athlete = await mkUser('dates');
    const p = await mkProgram(orgA);
    await expect(enroll(orgA, p, athlete, { endDate: '2027-01-04' })).rejects.toEqual(violates('program_enrollments_date_order'));
    await expect(enroll(orgA, p, athlete, { endedOn: '2027-01-11' })).rejects.toEqual(violates('program_enrollments_ended_complete'));
    await expect(enroll(orgA, p, athlete, { endedOn: '2027-04-01', endReason: 'removed_by_coach' })).rejects.toEqual(violates('program_enrollments_ended_in_range'));
  });

  it('a program that ever had an enrollment cannot be deleted; one without can, with its weekly times', async () => {
    const used = await mkProgram(orgA);
    await enroll(orgA, used, await mkUser('used'));
    await expect(db.delete(trainingPrograms).where(eq(trainingPrograms.id, used.program.id))).rejects.toThrow();
    const unused = await mkProgram(orgA);
    await db.delete(trainingPrograms).where(eq(trainingPrograms.id, unused.program.id));
    expect(await db.select().from(sessionSeries).where(eq(sessionSeries.id, unused.series.id))).toEqual([]);
  });
});

describe('references stay inside one organization', () => {
  it('refuses every reference to a row of another organization', async () => {
    const athlete = await mkUser('xorg');
    const a = await mkProgram(orgA);
    const b = await mkProgram(orgB);
    const sessionB = await mkSession(orgB);
    const enrolledA = await enroll(orgA, a, athlete);
    const enrolledB = await enroll(orgB, b, athlete);
    const locationB = (await mkLocation(orgB)).id;
    const series = { organizationId: orgA, programId: a.program.id, dayOfWeek: 2, startTime: '17:00', endTime: '18:00', locationId: a.series.locationId, spots: 2 };
    const spot = { organizationId: orgA, enrollmentId: enrolledA.enrollment.id, seriesId: a.series.id, athleteId: athlete, fromDate: '2027-01-04', toDate: '2027-01-11' };
    const refused: Array<[string, () => Promise<unknown>]> = [
      ['session_series_program_org_fk', async () => db.insert(sessionSeries).values({ ...series, programId: b.program.id })],
      ['session_series_location_org_fk', async () => db.insert(sessionSeries).values({ ...series, locationId: locationB })],
      ['session_series_replaces_org_fk', async () => db.insert(sessionSeries).values({ ...series, startsOn: '2027-02-01', replacesSeriesId: b.series.id })],
      ['program_enrollments_program_org_fk', async () => db.insert(programEnrollments).values({
        organizationId: orgA, programId: b.program.id, athleteId: athlete, startDate: '2028-01-03', endDate: '2028-02-28' })],
      ['session_standing_spots_enrollment_org_fk', async () => db.insert(sessionStandingSpots).values({ ...spot, enrollmentId: enrolledB.enrollment.id })],
      ['session_standing_spots_series_org_fk', async () => db.insert(sessionStandingSpots).values({ ...spot, seriesId: b.series.id })],
      ['training_sessions_location_org_fk', () => mkSession(orgA, { locationId: locationB })],
      ['training_sessions_program_org_fk', () => mkSession(orgA, { programId: b.program.id, bookingMode: 'coach_assigned' })],
      ['training_sessions_series_org_fk', () => programSession(orgA, a, { seriesId: b.series.id })],
      ['training_sessions_makeup_org_fk', () => mkSession(orgA, { programId: a.program.id, bookingMode: 'coach_assigned', makeupForSessionId: sessionB.id })],
      ['session_bookings_session_org_fk', () => book(orgA, sessionB.id, athlete)],
      ['session_bookings_enrollment_org_fk', async () => book(orgA, (await mkSession(orgA)).id, athlete, { enrollmentId: enrolledB.enrollment.id })],
      ['evaluation_requests_session_org_fk', () => askEvaluation(orgA, sessionB.id)],
      ['session_email_outbox_session_org_fk', async () => db.insert(sessionEmailOutbox).values({
        organizationId: orgA, athleteId: athlete, sessionId: sessionB.id, recipientEmail: 'a@example.com', kind: 'x', sendAt: new Date(), dedupeKey: `${PREFIX}${uid()}` })],
    ];
    for (const [constraint, write] of refused) await expect(write(), constraint).rejects.toEqual(violates(constraint));
  });
});

describe('session_history, settings, safety info and outbox', () => {
  it('an email is sent or given up, never both', async () => {
    const athlete = await mkUser('gaveup');
    const session = await mkSession(orgA);
    const mail = { organizationId: orgA, athleteId: athlete, sessionId: session.id, recipientEmail: 'a@example.com', kind: 'x', sendAt: new Date() };
    await db.insert(sessionEmailOutbox).values({ ...mail, dedupeKey: `${PREFIX}${uid()}`, gaveUpAt: new Date() });
    await expect(db.insert(sessionEmailOutbox).values({ ...mail, dedupeKey: `${PREFIX}${uid()}`, gaveUpAt: new Date(), sentAt: new Date() }))
      .rejects.toEqual(violates('session_email_outbox_sent_or_gave_up'));
  });

  it('history about an athlete must name the athlete, so deletion and export can find it', async () => {
    const row = { organizationId: orgA, entityId: crypto.randomUUID(), action: 'updated', actorType: 'coach' as const };
    for (const entityType of ['booking', 'enrollment', 'standing_spot', 'athlete_settings', 'waiver'] as const) {
      await expect(db.insert(sessionHistory).values({ ...row, entityType })).rejects.toEqual(violates('session_history_athlete_named'));
    }
    await db.insert(sessionHistory).values({ ...row, entityType: 'session' });
  });

  it('keeps one settings row and one safety row per organization and athlete, and one email per key', async () => {
    const athlete = await mkUser('one');
    for (const organizationId of [orgA, orgB]) {
      await db.insert(sessionAthleteSettings).values({ organizationId, athleteId: athlete });
      await db.insert(athleteSafetyInfo).values({ organizationId, athleteId: athlete });
    }
    await expect(db.insert(sessionAthleteSettings).values({ organizationId: orgA, athleteId: athlete })).rejects.toEqual(violates('session_athlete_settings_org_athlete_uniq'));
    await expect(db.insert(athleteSafetyInfo).values({ organizationId: orgA, athleteId: athlete })).rejects.toEqual(violates('athlete_safety_info_org_athlete_uniq'));
    const mail = { organizationId: orgA, athleteId: athlete, recipientEmail: 'a@example.com', kind: 'x', sendAt: new Date(), dedupeKey: `${PREFIX}${uid()}` };
    await db.insert(sessionEmailOutbox).values(mail);
    await expect(db.insert(sessionEmailOutbox).values(mail)).rejects.toEqual(violates('session_email_outbox_dedupe_key_unique'));
  });
});

it('ATHLETE_TABLES lists every session table with an athlete_id, so the privacy tests below cover all of them', () => {
  const withAthlete = Object.values(sessionTables).filter((t: any) => t.athleteId).map((t: any) => getTableName(t));
  expect(withAthlete.sort()).toEqual(Object.keys(ATHLETE_TABLES).sort());
});

describe('deleting people and organizations', () => {
  it.each(['deleteAthlete', 'hardDeleteUser'] as const)('storage.%s removes every row about the athlete and no session', async (fn) => {
    const athlete = await mkUser(fn);
    const other = await mkUser('other');
    const { session } = await seedAll(orgA, athlete);
    await seedAll(orgB, athlete);
    await seedAll(orgA, other);
    expect(await countAll(athlete)).toEqual(each(2));
    await storage[fn](athlete);
    expect(await countAll(athlete)).toEqual(each(0));
    expect(await countAll(other)).toEqual(each(1));
    expect(await db.select().from(trainingSessions).where(eq(trainingSessions.id, session.id))).toHaveLength(1);
  });

  it('deleting a coach keeps the athlete rows and clears the actor', async () => {
    const leaving = await mkUser('leaving');
    const athlete = await mkUser('stays');
    const session = await mkSession(orgA, { createdBy: leaving });
    const booking = await book(orgA, session.id, athlete, { bookedBy: leaving, checkedInAt: new Date(), checkedInBy: leaving });
    await storage.hardDeleteUser(leaving);
    const [row] = await db.select().from(sessionBookings).where(eq(sessionBookings.id, booking.id));
    expect(row).toMatchObject({ bookedBy: null, checkedInBy: null, checkedInAt: expect.any(Date) });
  });

  it('storage.deleteUser (soft delete) removes safety info, evaluation requests and unsent emails, ends the future booking and the enrollment, and keeps the history', async () => {
    const athlete = await mkUser('soft');
    await seedAll(orgA, athlete);
    await db.insert(sessionEmailOutbox).values({
      organizationId: orgA, athleteId: athlete, recipientEmail: 'a@example.com', kind: 'x', sendAt: new Date(), sentAt: new Date(), dedupeKey: `${PREFIX}${uid()}`,
    });
    await storage.deleteUser(athlete);
    // The sent email stays; the ends of the booking and the enrollment are two more history rows
    expect(await countAll(athlete)).toEqual({ ...each(1), athlete_safety_info: 0, evaluation_requests: 0, session_history: 3 });
    const [enrollment] = await db.select().from(programEnrollments).where(eq(programEnrollments.athleteId, athlete));
    expect(enrollment.endReason).toBe('left_organization');
    const [booking] = await db.select().from(sessionBookings).where(eq(sessionBookings.athleteId, athlete));
    expect(booking).toMatchObject({ status: 'ended', endReason: 'left_organization' });
    const [mail] = await db.select().from(sessionEmailOutbox).where(eq(sessionEmailOutbox.athleteId, athlete));
    expect(mail.sentAt).not.toBeNull();
  });

  it('storage.deleteOrganization removes all its session data', async () => {
    const doomed = await mkOrg();
    const athlete = await mkUser('doomed');
    const { session } = await seedAll(doomed, athlete);
    await askEvaluation(doomed, session.id, { status: 'requested' });
    await db.insert(evaluationRefundChecks).values({ organizationId: doomed, contactEmail: 'pat@example.com', payment: 'paid', markedAt: new Date() });
    await mkSession(doomed, { makeupForSessionId: session.id, programId: session.programId, bookingMode: 'coach_assigned' });
    await storage.deleteOrganization(doomed);
    expect(await countAll(athlete)).toEqual(each(0));
    await askEvaluation(orgA, (await mkSession(orgA)).id); // of another organization
    for (const t of [trainingSessions, trainingPrograms, sessionSeries, sessionLocations, evaluationRequests, evaluationRefundChecks]) {
      expect(await db.select().from(t).where(eq(t.organizationId, doomed))).toEqual([]);
    }
  });
});

describe('COPPA export and deletion', () => {
  it('exports every session record of the athlete in every organization, and none of another athlete', async () => {
    const x = await mkUser('expx');
    const y = await mkUser('expy');
    const a = await seedAll(orgA, x);
    const b = await seedAll(orgB, x);
    await seedAll(orgA, y);
    const { sessionData } = await (new CoppaExportService() as any).buildExportBundle(x);
    expect(sessionData.bookings.map((r: any) => r.id).sort()).toEqual([a.booking.id, b.booking.id].sort());
    expect(sessionData.bookings[0]).toMatchObject({ sessionName: 'Acceleration', sessionDate: '2027-01-05', status: 'active', checkedInAt: expect.any(Date) });
    expect(sessionData.enrollments.map((r: any) => r.id).sort()).toEqual([a.enrollment.id, b.enrollment.id].sort());
    expect(sessionData.enrollments[0]).toMatchObject({ programName: '8-Week', startDate: '2027-01-04' });
    expect(sessionData.weeklyTimes.map((r: any) => r.id).sort()).toEqual([a.spot.id, b.spot.id].sort());
    expect(sessionData.weeklyTimes[0]).toMatchObject({ dayOfWeek: 2, startTime: '17:00:00' });
    expect(sessionData.history).toHaveLength(2);
    expect(sessionData.settings).toHaveLength(2);
    expect(sessionData.safetyInfo[0]).toMatchObject({ emergencyContactName: 'Pat', emergencyContactPhone: '555-0100' });
    expect(sessionData.waivers[0]).toMatchObject({ signerName: 'Pat', waiverVersion: 1 });
    expect(sessionData.waiversNote).toMatch(/not the day it was signed/);
    expect(sessionData.waiversNote).toMatch(/signedByGuardian .* age known on that day/);
    expect(sessionData.emails).toHaveLength(2);
    expect(sessionData.evaluationRequests.map((r: any) => r.id).sort()).toEqual([a.evaluation.id, b.evaluation.id].sort());
    expect(sessionData.evaluationRequests[0]).toMatchObject({ sessionDate: '2027-01-05', athleteFirstName: 'Test', injuryAnswer: 'yes' });
    expect(JSON.stringify(sessionData)).not.toContain('HASH-');
    expect(JSON.stringify(sessionData)).not.toContain('SECRET-TOKEN');
    expect(JSON.stringify(sessionData)).not.toContain(y);
  });

  it('a deletion request deletes everything for the athlete, in every organization, and nothing of another athlete', async () => {
    const x = await mkUser('delx');
    const y = await mkUser('dely');
    const { session } = await seedAll(orgA, x);
    await seedAll(orgB, x);
    await seedAll(orgA, y);
    const [req] = await db.insert(dataDeletionRequests).values({ athleteUserId: x, requestedByEmail: 'parent@example.com', status: 'pending' } as any)
      .returning({ id: dataDeletionRequests.id });
    const result = await new CoppaDeletionService().processDeletion(req.id, siteAdmin);
    expect(result.success).toBe(true);
    for (const table of Object.keys(ATHLETE_TABLES)) expect(result.deletedCategories).toContain(`${table === 'waiver_records' ? 'coach_marks_that_a_waiver_was_signed' : table} (2)`);
    expect(await countAll(x)).toEqual(each(0));
    expect(await countAll(y)).toEqual(each(1));
    expect(await db.select().from(trainingSessions).where(eq(trainingSessions.id, session.id))).toHaveLength(1);
  });
});

describe('evaluation requests from before the account (by proven contact email, in the organizations of the athlete)', () => {
  const PARENT = `${PREFIX}parent_${uid()}@example.com`;
  const consent = (athleteUserId: string, parentEmail: string, confirmedAt: Date | null = new Date()) =>
    db.insert(parentalConsents).values({ athleteUserId, parentEmail, tokenHash: uid(), status: confirmedAt ? 'confirmed' : 'pending', confirmedAt, expiresAt: new Date() } as any);
  /** An account that redeemed the link emailed to its address */
  const provenAccount = async (tag: string, email: string) => {
    const id = await mkUser(tag, { emails: [email] });
    await db.insert(emailVerificationTokens).values({ userId: id, email, token: uid(), isUsed: true, expiresAt: new Date() });
    return id;
  };
  const seed = async () => {
    const session = await mkSession(orgA, { bookingMode: 'request' });
    const ask = (extra: object) => askEvaluation(orgA, session.id, { status: 'requested', contactEmail: PARENT, athleteFirstName: 'Sam', ...extra });
    const child = await mkUser('evchild', { firstName: 'Sam', parentEmail: PARENT.toUpperCase() });
    await join(child, orgA);
    await consent(child, PARENT.toUpperCase());
    await consent(child, 'pending@example.com', null);
    const linkedEmail = `${PREFIX}linked_${uid()}@example.com`;
    const linked = await provenAccount('evparent', linkedEmail);
    await db.insert(parentAthleteLinks).values({ parentUserId: linked, parentEmail: 'Invited@Example.com', athleteUserId: child, isActive: true } as any);
    const theirs = [
      await ask({ athleteFirstName: ' sam' }),
      await ask({ status: 'unconfirmed', confirmedAt: null }),
      await ask({ contactEmail: linkedEmail }), // the account of a linked parent
    ].map((r) => r.id).sort();
    const others = [
      await ask({ athleteFirstName: 'Kim', birthDate: '2013-01-01' }), // a sibling
      await ask({ athleteFirstName: 'Kim' }), // a twin
      await ask({ birthDate: '2013-01-01' }), // a relative of the same name
      await ask({ contactEmail: 'someone.else@example.com' }),
      await ask({ contactEmail: 'pending@example.com' }), // asked for consent, never answered
      await ask({ contactEmail: 'invited@example.com' }), // on the parent link, never proven
      await ask({ athleteId: await mkUser('linked') }), // already another athlete's
    ].map((r) => r.id).sort();
    return { child, theirs, others, session };
  };
  const left = async (sessionId: string) => (await db.select().from(evaluationRequests).where(eq(evaluationRequests.sessionId, sessionId))).map((r) => r.id).sort();
  const exported = async (athleteId: string) =>
    (await (new CoppaExportService() as any).buildExportBundle(athleteId)).sessionData.evaluationRequests.map((r: any) => r.id).sort();
  const processDeletion = async (athleteUserId: string) => {
    const [req] = await db.insert(dataDeletionRequests).values({ athleteUserId, requestedByEmail: PARENT, status: 'pending' } as any).returning({ id: dataDeletionRequests.id });
    return new CoppaDeletionService().processDeletion(req.id, siteAdmin);
  };

  it('are exported and deleted with the athlete; those of a sibling, a twin or another family are not', async () => {
    const { child, theirs, others, session } = await seed();
    expect(await exported(child)).toEqual(theirs);
    expect((await processDeletion(child)).deletedCategories).toContain('evaluation_requests (3)');
    expect(await left(session.id)).toEqual(others);
  });

  it('show the contact details to the parent who asked only', async () => {
    const { child } = await seed();
    const rows = async (email: string) => (await (new CoppaExportService() as any).buildExportBundle(child, [child], { email })).sessionData.evaluationRequests;
    const contact = { parentFirstName: 'Pat', contactPhone: '555-0100', contactEmail: PARENT };
    expect((await rows(PARENT)).filter((r: any) => r.contactEmail === PARENT)).toMatchObject([contact, contact]);
    const others = await rows('other.parent@example.com');
    expect(others).toHaveLength(3);
    expect(JSON.stringify(others)).not.toMatch(new RegExp(`${PARENT}|Pat|555-0100`));
    await processDeletion(child); // the next tests use the same family
  });

  it('are deleted when a merge left the proof on the old account and moved the membership to the other', async () => {
    const { child, theirs, others, session } = await seed();
    const survivor = await mkUser('evsurvivor', { firstName: 'Sam' });
    await db.update(userOrganizations).set({ userId: survivor }).where(eq(userOrganizations.userId, child));
    await db.update(users).set({ isActive: false }).where(eq(users.id, child));
    const [audit] = await db.insert(auditLogs).values({ action: 'profile_merge', details: JSON.stringify({ sourceUserId: child, targetUserId: survivor }) }).returning();
    const [req] = await db.insert(dataDeletionRequests).values({ athleteUserId: survivor, requestedByEmail: PARENT }).returning();
    const result = await new CoppaDeletionService().processDeletion(req.id, siteAdmin, undefined, undefined, [child, survivor]);
    expect(result.deletedCategories).toContain(`evaluation_requests (${theirs.length})`);
    expect(await left(session.id)).toEqual(others);
    await db.delete(auditLogs).where(eq(auditLogs.id, audit.id));
  });

  it('an organization that makes a child with the address of a family gets nothing of that family, also when the family has a proven account', async () => {
    const victimEmail = `${PREFIX}victim_${uid()}@example.com`;
    const victim = await provenAccount('victim', victimEmail);
    const [here, elsewhere] = [await mkSession(orgA, { bookingMode: 'request' }), await mkSession(orgB, { bookingMode: 'request' })];
    for (const [org, session] of [[orgA, here], [orgB, elsewhere]] as const) await askEvaluation(org, session.id, { status: 'requested', contactEmail: victimEmail, athleteFirstName: 'Sam' });
    const fake = await mkUser('fake', { firstName: 'Sam', emails: [victimEmail], parentEmail: victimEmail });
    await join(fake, orgA);
    expect(await exported(fake)).toEqual([]);
    // Even a link to the account of the family opens only the organization's own requests
    await db.insert(parentAthleteLinks).values({ parentUserId: victim, parentEmail: victimEmail, athleteUserId: fake, isActive: true } as any);
    expect(await exported(fake)).toEqual(await left(here.id));
    await processDeletion(fake);
    expect(await left(elsewhere.id)).toHaveLength(1);
  });

  it('refund notes of the family are exported and deleted by proven parent email, in every organization; a plain delete of the athlete keeps them', async () => {
    const { child } = await seed();
    const note = async (organizationId: string, contactEmail: string) =>
      (await db.insert(evaluationRefundChecks).values({ organizationId, contactEmail, payment: 'paid', markedAt: new Date() }).returning())[0].id;
    const theirs = [await note(orgA, PARENT), await note(orgB, PARENT)].sort();
    const others = [await note(orgA, 'someone.else@example.com'), await note(orgA, 'pending@example.com'), await note(orgA, 'invited@example.com')].sort();
    const all = async () => (await db.select().from(evaluationRefundChecks).where(inArray(evaluationRefundChecks.organizationId, [orgA, orgB]))).map((r) => r.id).sort();
    const { sessionData } = await (new CoppaExportService() as any).buildExportBundle(child, [child], { email: PARENT });
    expect(sessionData.evaluationRefundChecks.map((r: any) => r.id).sort()).toEqual(theirs);
    expect(sessionData.evaluationRefundChecks[0]).toMatchObject({ contactEmail: PARENT, payment: 'paid', markedAt: expect.any(Date) });
    const sibling = await mkUser('evsibling', { parentEmail: PARENT });
    await consent(sibling, PARENT);
    await storage.deleteAthlete(sibling);
    expect(await all()).toEqual([...theirs, ...others].sort());
    expect((await processDeletion(child)).deletedCategories).toContain('evaluation_refund_checks (2)');
    expect(await all()).toEqual(others);
    await db.delete(evaluationRefundChecks).where(inArray(evaluationRefundChecks.id, others));
  });

  it.each(['deleteUser', 'hardDeleteUser', 'deleteAthlete'] as const)('storage.%s deletes them too, and only them', async (fn) => {
    const { child, others, session } = await seed();
    await storage[fn](child);
    expect(await left(session.id)).toEqual(others);
  });

  it('the proof of the athlete\'s own account counts too', async () => {
    const email = `${PREFIX}own_${uid()}@example.com`;
    const adult = await provenAccount('own', email);
    await join(adult, orgA);
    const session = await mkSession(orgA, { bookingMode: 'request' });
    await askEvaluation(orgA, session.id, { status: 'requested', contactEmail: email, parentFirstName: null, parentLastName: null });
    await storage.deleteUser(adult);
    expect(await left(session.id)).toEqual([]);
  });
});

describe('evaluation_requests', () => {
  it('is confirmed or not, and closed or not, never half', async () => {
    const session = await mkSession(orgA, { bookingMode: 'request' });
    const ask = (extra: object) => askEvaluation(orgA, session.id, extra);
    await expect(ask({ status: 'unconfirmed' })).rejects.toEqual(violates('evaluation_requests_confirmed_at'));
    await expect(ask({ status: 'requested', confirmedAt: null })).rejects.toEqual(violates('evaluation_requests_confirmed_at'));
    await expect(ask({ status: 'declined' })).rejects.toEqual(violates('evaluation_requests_closed_at'));
    await expect(ask({ closedAt: new Date() })).rejects.toEqual(violates('evaluation_requests_closed_at'));
    await expect(ask({ parentLastName: null })).rejects.toEqual(violates('evaluation_requests_parent_name'));
    await expect(ask({ injuryAnswer: 'knee' })).rejects.toEqual(violates('evaluation_requests_injury_valid'));
    await expect(ask({ status: 'x' })).rejects.toEqual(violates('evaluation_requests_status_valid'));
  });
});

describe('profile merge', () => {
  const pair = async () => {
    const [src, dst] = [await mkUser('src'), await mkUser('dst')];
    for (const id of [src, dst]) await join(id, orgA);
    return { src, dst, merge: () => new ProfileMergeService().mergeProfiles(orgA, src, dst, siteAdmin) };
  };
  const rows = async (table: any, athleteId: string) => (await db.select().from(table).where(eq(table.athleteId, athleteId))) as any[];

  it('moves every session record of the source, in every organization, to the target', async () => {
    const { src, dst, merge } = await pair();
    await join(src, orgB); // else the merge would end the booking there
    await seedAll(orgA, src);
    await seedAll(orgB, src);
    const bystander = await mkUser('by');
    await seedAll(orgA, bystander);
    const result = await merge();
    expect(result.summary.sessionBookingsTransferred).toBe(2);
    expect(await countAll(src)).toEqual(each(0));
    expect(await countAll(dst)).toEqual(each(2));
    expect(await countAll(bystander)).toEqual(each(1));
  });

  it('keeps one active booking when both are on the same session, with the check-in and overrides of either', async () => {
    const { src, dst, merge } = await pair();
    const session = await mkSession(orgA);
    const ended = await book(orgA, session.id, src, { status: 'ended', endedAt: new Date(), endReason: 'cancelled_by_family' });
    await book(orgA, session.id, src, { checkedInAt: new Date('2027-01-05T23:01:00Z'), checkedInBy: coach, overrides: ['over_capacity', 'paused'] });
    const kept = await book(orgA, session.id, dst, { overrides: ['paused'] });
    await merge();
    const after = await rows(sessionBookings, dst);
    expect(after.map((r) => r.id).sort()).toEqual([ended.id, kept.id].sort());
    expect(after.find((r) => r.id === kept.id)).toMatchObject({ checkedInAt: new Date('2027-01-05T23:01:00Z'), checkedInBy: coach });
    expect(after.find((r) => r.id === kept.id).overrides.sort()).toEqual(['over_capacity', 'paused']);
  });

  it('keeps the newer answer when both are on the same session, and the export has it', async () => {
    const answer = (reply: string, day: number) => ({ reply, replyStartsAt: new Date('2027-01-05T23:00:00Z'), repliedAt: new Date(Date.UTC(2027, 0, day)) });
    for (const [ofSource, ofTarget, expected] of [[answer('no', 3), answer('yes', 2), 'no'], [answer('no', 1), answer('yes', 2), 'yes'], [answer('no', 1), {}, 'no'], [{}, answer('yes', 2), 'yes'], [{}, {}, null]] as const) {
      const { src, dst, merge } = await pair();
      const session = await mkSession(orgA);
      await book(orgA, session.id, src, ofSource);
      await book(orgA, session.id, dst, ofTarget);
      await merge();
      expect((await rows(sessionBookings, dst)).map((r) => r.reply)).toEqual([expected]);
      expect((await exportAthleteSessionData([dst])).bookings).toMatchObject([expected ? { reply: expected, repliedAt: expect.any(Date), replyStartsAt: expect.any(Date) } : { reply: null, repliedAt: null, replyStartsAt: null }]);
    }
  });

  it('folds an overlapping enrollment in the same program into the target enrollment, keeping its bookings and closed spots', async () => {
    const { src, dst, merge } = await pair();
    const p = await mkProgram(orgA);
    const s = await enroll(orgA, p, src, { startDate: '2027-01-11', endDate: '2027-03-08' });
    const [closed] = await db.insert(sessionStandingSpots).values({
      organizationId: orgA, enrollmentId: s.enrollment.id, seriesId: p.series.id, athleteId: src, fromDate: '2027-01-11', toDate: '2027-01-18',
    }).returning();
    const booking = await book(orgA, (await programSession(orgA, p)).id, src, { enrollmentId: s.enrollment.id });
    const t = await enroll(orgA, p, dst);
    const renewal = await db.insert(programEnrollments).values({
      organizationId: orgA, programId: p.program.id, athleteId: src, startDate: '2027-03-08', endDate: '2027-05-03',
    }).returning();
    await merge();
    const enrollments = await rows(programEnrollments, dst);
    expect(enrollments.map((r) => r.id).sort()).toEqual([t.enrollment.id, renewal[0].id].sort());
    // Two live enrollments: the earlier start and the later end
    expect(enrollments.find((r) => r.id === t.enrollment.id)).toMatchObject({ startDate: '2027-01-04', endDate: '2027-03-08', endedOn: null });
    expect((await rows(sessionBookings, dst))[0]).toMatchObject({ id: booking.id, enrollmentId: t.enrollment.id });
    const spots = await rows(sessionStandingSpots, dst);
    expect(spots.map((r) => r.id).sort()).toEqual([t.spot.id, s.spot.id, closed.id].sort());
    // The target's place ran to its own earlier end; the source's stays open to the later one
    expect(spots.find((r) => r.id === t.spot.id).toDate).toBe('2027-03-01');
    expect(spots.find((r) => r.id === s.spot.id).toDate).toBeNull();
    expect(spots.every((r) => r.enrollmentId === t.enrollment.id)).toBe(true);
  });

  const removed = { endedOn: '2027-01-18', endReason: 'removed_by_coach' };

  it.each([
    ['source', {}, removed],
    ['target', removed, {}],
  ])('stays enrolled when only the %s enrollment is live, without reviving the ended weekly time', async (_live, sourceEnd, targetEnd) => {
    // "source" row: source live, target ended; and the reverse
    const { src, dst, merge } = await pair();
    const p = await mkProgram(orgA);
    const { id: _i, createdAt: _c, updatedAt: _u, ...first } = p.series;
    const [thursday] = await db.insert(sessionSeries).values({ ...first, dayOfWeek: 4 }).returning();
    const s = await enroll(orgA, p, src, sourceEnd);
    const t = await enroll(orgA, { program: p.program, series: thursday }, dst, targetEnd);
    const booking = await book(orgA, (await programSession(orgA, p)).id, src, { enrollmentId: s.enrollment.id });
    await merge();
    const [enrollment, ...more] = await rows(programEnrollments, dst);
    expect(more).toEqual([]);
    expect(enrollment).toMatchObject({ id: t.enrollment.id, startDate: '2027-01-04', endDate: '2027-03-01', endedOn: null, endReason: null });
    expect((await rows(sessionBookings, dst))[0]).toMatchObject({ id: booking.id, enrollmentId: t.enrollment.id });
    const [ended, live] = 'endedOn' in sourceEnd ? [s, t] : [t, s];
    const spots = await rows(sessionStandingSpots, dst);
    expect(spots.find((r) => r.id === ended.spot.id).toDate).toBe('2027-01-18');
    expect(spots.find((r) => r.id === live.spot.id).toDate).toBeNull();
  });

  it('when both enrollments ended early, keeps the later end and its reason', async () => {
    const { src, dst, merge } = await pair();
    const p = await mkProgram(orgA);
    await enroll(orgA, p, src, { endedOn: '2027-02-01', endReason: 'consent_revoked', overrides: ['paused'] });
    await enroll(orgA, p, dst, { ...removed, overrides: ['over_capacity'] });
    await merge();
    const [enrollment] = await rows(programEnrollments, dst);
    expect(enrollment).toMatchObject({ endDate: '2027-03-01', endedOn: '2027-02-01', endReason: 'consent_revoked' });
    expect(enrollment.overrides.sort()).toEqual(['over_capacity', 'paused']);
  });

  it('a source enrollment across two target enrollments goes to the live one and never overlaps the other', async () => {
    const { src, dst, merge } = await pair();
    const p = await mkProgram(orgA);
    const s = await enroll(orgA, p, src, { startDate: '2027-01-11', endDate: '2027-03-08' });
    const endedT = await enroll(orgA, p, dst, removed);
    await db.update(sessionStandingSpots).set({ toDate: '2027-01-18' }).where(eq(sessionStandingSpots.id, endedT.spot.id));
    const [liveT] = await db.insert(programEnrollments).values({
      organizationId: orgA, programId: p.program.id, athleteId: dst, startDate: '2027-02-01', endDate: '2027-03-29' }).returning();
    await merge();
    const after = await rows(programEnrollments, dst);
    expect(after).toHaveLength(2);
    expect(after.find((r) => r.id === endedT.enrollment.id)).toMatchObject({ startDate: '2027-01-04', endedOn: '2027-01-18' });
    expect(after.find((r) => r.id === liveT.id)).toMatchObject({ startDate: '2027-01-18', endDate: '2027-03-29', endedOn: null });
    expect((await rows(sessionStandingSpots, dst)).find((r) => r.id === s.spot.id)).toMatchObject({ enrollmentId: liveT.id, toDate: '2027-03-08' });
  });

  it('extends a live target only up to its own renewal', async () => {
    const { src, dst, merge } = await pair();
    const p = await mkProgram(orgA);
    await enroll(orgA, p, src, { startDate: '2027-01-11', endDate: '2027-03-22' });
    const t = await enroll(orgA, p, dst);
    const [renewal] = await db.insert(programEnrollments).values({
      organizationId: orgA, programId: p.program.id, athleteId: dst, startDate: '2027-03-08', endDate: '2027-05-03' }).returning();
    await merge();
    const after = await rows(programEnrollments, dst);
    expect(after).toHaveLength(2);
    expect(after.find((r) => r.id === t.enrollment.id)).toMatchObject({ startDate: '2027-01-04', endDate: '2027-03-08' });
    expect(after.find((r) => r.id === renewal.id)).toMatchObject({ startDate: '2027-03-08', endDate: '2027-05-03' });
  });

  it('keeps a renewal held by the other profile: its open spot gets the end date it already implied', async () => {
    const { src, dst, merge } = await pair();
    const p = await mkProgram(orgA);
    const t = await enroll(orgA, p, dst);
    const s = await enroll(orgA, p, src, { startDate: '2027-03-01', endDate: '2027-04-26' });
    await merge();
    expect(await rows(programEnrollments, dst)).toHaveLength(2);
    const spots = await rows(sessionStandingSpots, dst);
    expect(spots.find((r) => r.id === t.spot.id).toDate).toBeNull();
    expect(spots.find((r) => r.id === s.spot.id)).toMatchObject({ enrollmentId: s.enrollment.id, toDate: '2027-04-26' });
  });

  it.each([
    ['both complete: the target', ['Source', '555-0101'], ['Target', '555-0102'], ['Target', '555-0102']],
    ['neither complete: the target', [null, '555-0101'], ['Target', null], ['Target', null]],
    ['target empty: the source, even if incomplete', ['Source', null], [null, null], ['Source', null]],
    ['target blank text counts as missing', ['Source', '555-0101'], ['Target', ''], ['Source', '555-0101']],
  ])('emergency contact, %s', async (_label, source, target, expected) => {
    const { src, dst, merge } = await pair();
    const contact = ([emergencyContactName, emergencyContactPhone]: (string | null)[]) => ({ emergencyContactName, emergencyContactPhone });
    await db.insert(athleteSafetyInfo).values([
      { organizationId: orgA, athleteId: src, ...contact(source) },
      { organizationId: orgA, athleteId: dst, ...contact(target) },
    ]);
    await merge();
    expect((await rows(athleteSafetyInfo, dst))[0]).toMatchObject(contact(expected));
  });

  it('stays paused when either profile was paused, and keeps the complete emergency contact without mixing two', async () => {
    const { src, dst, merge } = await pair();
    await db.insert(sessionAthleteSettings).values([
      { organizationId: orgA, athleteId: src, pausedAt: new Date(), pausedBy: coach, coachSetGroup: 'youth' },
      { organizationId: orgA, athleteId: dst },
    ]);
    await db.insert(athleteSafetyInfo).values([
      { organizationId: orgA, athleteId: src, emergencyContactName: 'Source', emergencyContactPhone: '555-0101' },
      { organizationId: orgA, athleteId: dst, emergencyContactName: 'Target' },
    ]);
    await merge();
    const [settings, ...moreSettings] = await rows(sessionAthleteSettings, dst);
    expect(moreSettings).toEqual([]);
    expect(settings).toMatchObject({ pausedAt: expect.any(Date), pausedBy: coach, coachSetGroup: 'youth' });
    const [safety, ...moreSafety] = await rows(athleteSafetyInfo, dst);
    expect(moreSafety).toEqual([]);
    expect(safety).toMatchObject({ emergencyContactName: 'Source', emergencyContactPhone: '555-0101' }); // the only complete contact
  });

  it('a form opened on either profile before the merge is stale after it', async () => {
    const { src, dst, merge } = await pair();
    const later = new Date(Date.now() + 60_000);
    await db.insert(athleteSafetyInfo).values([
      { organizationId: orgA, athleteId: src, emergencyContactName: 'Source', emergencyContactPhone: '555-0101', updatedAt: later },
      { organizationId: orgA, athleteId: dst, emergencyContactName: 'Target' },
    ]);
    await merge();
    const [safety] = await rows(athleteSafetyInfo, dst);
    expect(safety.updatedAt.getTime()).toBeGreaterThan(later.getTime());
    // The values that form would have overwritten: the complete contact
    expect(safety).toMatchObject({ emergencyContactName: 'Source', emergencyContactPhone: '555-0101' });
  });
});
