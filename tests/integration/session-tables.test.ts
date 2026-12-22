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
  athleteSafetyInfo, auditLogs, coppaAuditLog, dataDeletionRequests, organizations, programEnrollments, sessionAthleteSettings,
  sessionBookings, sessionEmailOutbox, sessionHistory, sessionLocations, sessionSeries, sessionStandingSpots,
  trainingPrograms, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import * as sessionTables from '@shared/schema/tables/training-sessions';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { CoppaExportService } from '../../packages/api/services/coppa-export-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {},
  EmailService: vi.fn().mockImplementation(() => ({
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  })),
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
    organizationId, name: 'Acceleration', ageGroup: 'youth', locationId: (await mkLocation(organizationId)).id,
    sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', spots: 6, bookingMode: 'open', ...extra,
  } as any).returning())[0];
const mkProgram = async (organizationId: string) => {
  const [program] = await db.insert(trainingPrograms).values({ organizationId, name: '8-Week', weeks: 8, ageGroup: 'youth', status: 'published' }).returning();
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
  waiver_records: waiverRecords, session_email_outbox: sessionEmailOutbox,
};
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
    organizationId, athleteId, emergencyContactName: 'Pat', emergencyContactPhone: '555-0100', medicalNotes: 'Asthma',
  });
  await db.insert(waiverRecords).values({
    organizationId, athleteId, signerName: 'Pat', signedOn: '2027-01-02', waiverVersion: 1, copyLocation: 'Drive', markedBy: coach,
  });
  await db.insert(sessionEmailOutbox).values({
    organizationId, athleteId, recipientEmail: 'pat@example.com', kind: 'booking_confirmed', payload: { cancelToken: 'SECRET-TOKEN' },
    sendAt: new Date(), dedupeKey: `${PREFIX}${uid()}`,
  });
  return { p, session, enrollment, spot, booking };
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
    ['unknown age group', { ageGroup: 'all' }, 'training_sessions_age_group_valid'],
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
  });

  it('a session that was ever booked cannot be deleted', async () => {
    const session = await mkSession(orgA);
    await book(orgA, session.id, await mkUser('keep'), { status: 'ended', endedAt: new Date(), endReason: 'removed_by_coach' });
    await expect(db.delete(trainingSessions).where(eq(trainingSessions.id, session.id))).rejects.toThrow();
  });
});

describe('programs', () => {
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

describe('session_history, settings, safety info and outbox', () => {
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

  it('storage.deleteUser (soft delete) removes safety info and unsent emails and keeps the attendance history', async () => {
    const athlete = await mkUser('soft');
    await seedAll(orgA, athlete);
    await db.insert(sessionEmailOutbox).values({
      organizationId: orgA, athleteId: athlete, recipientEmail: 'a@example.com', kind: 'x', sendAt: new Date(), sentAt: new Date(), dedupeKey: `${PREFIX}${uid()}`,
    });
    await storage.deleteUser(athlete);
    expect(await countAll(athlete)).toEqual({ ...each(1), athlete_safety_info: 0 }); // the sent email stays
    const [mail] = await db.select().from(sessionEmailOutbox).where(eq(sessionEmailOutbox.athleteId, athlete));
    expect(mail.sentAt).not.toBeNull();
  });

  it('storage.deleteOrganization removes all its session data', async () => {
    const doomed = await mkOrg();
    const athlete = await mkUser('doomed');
    const { session } = await seedAll(doomed, athlete);
    await mkSession(doomed, { makeupForSessionId: session.id, programId: session.programId, bookingMode: 'coach_assigned' });
    await storage.deleteOrganization(doomed);
    expect(await countAll(athlete)).toEqual(each(0));
    for (const t of [trainingSessions, trainingPrograms, sessionSeries, sessionLocations]) {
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
    expect(sessionData.safetyInfo[0]).toMatchObject({ emergencyContactName: 'Pat', medicalNotes: 'Asthma' });
    expect(sessionData.waivers[0]).toMatchObject({ signerName: 'Pat', waiverVersion: 1 });
    expect(sessionData.emails).toHaveLength(2);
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
    for (const table of Object.keys(ATHLETE_TABLES)) expect(result.deletedCategories).toContain(`${table} (2)`);
    expect(await countAll(x)).toEqual(each(0));
    expect(await countAll(y)).toEqual(each(1));
    expect(await db.select().from(trainingSessions).where(eq(trainingSessions.id, session.id))).toHaveLength(1);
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

  it('keeps one active booking when both are on the same session, with the check-in of either', async () => {
    const { src, dst, merge } = await pair();
    const session = await mkSession(orgA);
    const ended = await book(orgA, session.id, src, { status: 'ended', endedAt: new Date(), endReason: 'cancelled_by_family' });
    await book(orgA, session.id, src, { checkedInAt: new Date('2027-01-05T23:01:00Z'), checkedInBy: coach });
    const kept = await book(orgA, session.id, dst);
    await merge();
    const after = await rows(sessionBookings, dst);
    expect(after.map((r) => r.id).sort()).toEqual([ended.id, kept.id].sort());
    expect(after.find((r) => r.id === kept.id)).toMatchObject({ checkedInAt: new Date('2027-01-05T23:01:00Z'), checkedInBy: coach });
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
    expect((await rows(programEnrollments, dst)).map((r) => r.id).sort()).toEqual([t.enrollment.id, renewal[0].id].sort());
    expect((await rows(sessionBookings, dst))[0]).toMatchObject({ id: booking.id, enrollmentId: t.enrollment.id });
    const spots = await rows(sessionStandingSpots, dst);
    expect(spots.map((r) => r.id).sort()).toEqual([t.spot.id, closed.id].sort());
    expect(spots.every((r) => r.enrollmentId === t.enrollment.id)).toBe(true);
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

  it('stays paused when either profile was paused, and combines safety info without mixing two contacts', async () => {
    const { src, dst, merge } = await pair();
    await db.insert(sessionAthleteSettings).values([
      { organizationId: orgA, athleteId: src, pausedAt: new Date(), pausedBy: coach, coachSetGroup: 'youth' },
      { organizationId: orgA, athleteId: dst },
    ]);
    await db.insert(athleteSafetyInfo).values([
      { organizationId: orgA, athleteId: src, emergencyContactName: 'Source', emergencyContactPhone: '555-0101', medicalNotes: 'Asthma' },
      { organizationId: orgA, athleteId: dst, emergencyContactName: 'Target', medicalNotes: 'Peanut allergy' },
    ]);
    await merge();
    const [settings, ...moreSettings] = await rows(sessionAthleteSettings, dst);
    expect(moreSettings).toEqual([]);
    expect(settings).toMatchObject({ pausedAt: expect.any(Date), pausedBy: coach, coachSetGroup: 'youth' });
    const [safety, ...moreSafety] = await rows(athleteSafetyInfo, dst);
    expect(moreSafety).toEqual([]);
    expect(safety).toMatchObject({ emergencyContactName: 'Target', emergencyContactPhone: null });
    expect(safety.medicalNotes).toContain('Peanut allergy');
    expect(safety.medicalNotes).toContain('Asthma');
  });
});
