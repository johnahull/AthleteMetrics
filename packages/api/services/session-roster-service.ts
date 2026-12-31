/**
 * Roster, check-in and attendance history (AM-FEAT-038, requirements R1-R6, A1-A8 and E10). The routes check the caller's
 * access. Never write a name or an emergency contact to session_history.
 */

import { and, desc, eq, inArray, isNotNull, like, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { athleteSafetyInfo, sessionBookings, sessionEmailOutbox, sessionHistory, sessionLocations, trainingSessions, users } from "@shared/schema";
import { attendanceOutcome, bookingBlock, checkInOpensAt, currentReply, fitsLevels, levelsOn, type AttendanceEntry, type RosterFlag, type SessionMessageResult, type SessionRoster } from "@shared/session-bookings";
import { getSessionAthlete, mayWriteAbout, settingsOf, waiversOnFile } from "./session-athlete-service";
import { activeBookings, lockAthletesOf } from "./session-booking-service";
import { lockSession, notFound, record, sessionCancelled, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { messageSender, queueFamilyEmails, reachableByMessage, startsWithin12Hours } from "./session-email-service";
import { getSession } from "./training-session-service";

export async function getRoster(sessionId: string, viewerId: string): Promise<SessionRoster> {
  const session = await getSession(sessionId);
  const { organizationId } = session;
  const [row] = await db.select().from(trainingSessions).where(eq(trainingSessions.id, sessionId));
  if (!row) throw notFound();
  const booked = await activeBookings(db, eq(sessionBookings.sessionId, sessionId));
  const [settings] = await settingsOf(db, organizationId);
  if (!settings) throw notFound();
  const onFile = await waiversOnFile(db, organizationId, booked);
  // Whether there is one, never what it says
  const contacts = await db.select({ athleteId: athleteSafetyInfo.athleteId }).from(athleteSafetyInfo).where(and(
    eq(athleteSafetyInfo.organizationId, organizationId), inArray(athleteSafetyInfo.athleteId, booked.map((b) => b.id)), isNotNull(athleteSafetyInfo.emergencyContactPhone),
  ));
  const hasContact = new Set(contacts.map((c) => c.athleteId));
  const opensAt = checkInOpensAt(row.startsAt);
  return {
    session,
    checkInOpensAt: opensAt.toISOString(),
    checkInOpen: opensAt <= new Date(),
    waiverRequired: needsWaiver(row, settings),
    waiverVersion: settings.waiverCurrentVersion,
    attendanceDoneAt: row.attendanceDoneAt?.toISOString() ?? null,
    athletes: booked.map((b) => {
      const member = b.isMember && !b.deletedAt;
      const block = member ? bookingBlock(b) : null;
      const flags: Array<RosterFlag | false | null> = [
        !onFile.has(b.id) && "no_waiver", !!b.pausedAt && "paused", !hasContact.has(b.id) && "no_emergency_contact", block,
        member && block !== "needs_age_group" && !fitsLevels(b, session) && "wrong_level", !member && "not_a_member",
      ];
      return {
        bookingId: b.bookingId, athleteId: b.id, name: b.name, checkedInAt: b.checkedInAt?.toISOString() ?? null, reply: currentReply(b, row.startsAt), levels: levelsOn(b, session.sessionDate),
        flags: flags.filter((flag): flag is RosterFlag => !!flag), canMarkWaiver: member && mayWriteAbout(b, viewerId),
      };
    }),
  };
}

/** Everyone who comes to an evaluation needs one: they are new here, and only then does the coach meet them */
const needsWaiver = (session: Pick<SessionRow, "bookingMode">, settings: { waiverRequired: boolean }) => settings.waiverRequired || session.bookingMode === "request";

/** Attendance of a cancelled session is never taken (A6) */
async function lockForAttendance(tx: Transaction, sessionId: string): Promise<SessionRow> {
  const session = await lockSession(tx, sessionId);
  if (session.status === "cancelled") throw sessionCancelled();
  if (checkInOpensAt(session.startsAt) > new Date()) throw new SessionRuleError(409, "Check-in opens 60 minutes before the session starts.", "check_in_closed");
  return session;
}

/** Checks in, or undoes it. Also after the session, and for an athlete who has left since (A4). Setting what is already set writes nothing. */
export async function setCheckIn(sessionId: string, bookingId: string, checkedIn: boolean, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const session = await lockForAttendance(tx, sessionId);
    const { organizationId } = session;
    const which = and(eq(sessionBookings.id, bookingId), eq(sessionBookings.sessionId, sessionId));
    const [booking] = await activeBookings(tx, which);
    if (!booking) throw new SessionRuleError(404, "The athlete is not booked on this session any more.");
    if (checkedIn === !!booking.checkedInAt) return;
    const [settings] = await settingsOf(tx, organizationId);
    if (!settings) throw notFound();
    if (checkedIn && needsWaiver(session, settings) && !(await waiversOnFile(tx, organizationId, [booking])).has(booking.id)) {
      throw new SessionRuleError(409, "No waiver on file. Mark the signed waiver first.", "no_waiver");
    }
    // The history row needs the athlete; locked before the booking, like a deletion does
    await tx.select({ id: users.id }).from(users).where(eq(users.id, booking.id)).for("key share");
    const now = new Date();
    const next = checkedIn ? { checkedInAt: now, checkedInBy: actorId } : { checkedInAt: null, checkedInBy: null };
    const updated = await tx.update(sessionBookings).set({ ...next, updatedAt: now })
      .where(and(which, eq(sessionBookings.status, "active"))).returning({ athleteId: sessionBookings.athleteId }); // another profile, if a merge just finished
    if (updated.length === 0) throw notFound(); // the athlete left at the same moment
    await record(tx, {
      organizationId, entityType: "booking", entityId: bookingId, athleteId: updated[0].athleteId, sessionId, action: checkedIn ? "checked_in" : "check_in_undone",
      earlierValues: { checkedInAt: booking.checkedInAt, checkedInBy: booking.checkedInBy }, newValues: next, actorId,
    });
  });
}

/** Done means that whoever is not checked in did not come, also when nobody is (A5) */
export async function setAttendanceDone(sessionId: string, done: boolean, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const session = await lockForAttendance(tx, sessionId);
    if (done === !!session.attendanceDoneAt) return;
    const next = done ? { attendanceDoneAt: new Date(), attendanceDoneBy: actorId } : { attendanceDoneAt: null, attendanceDoneBy: null };
    // updated_at stays: it protects the session's details, which this does not change
    await tx.update(trainingSessions).set(next).where(eq(trainingSessions.id, sessionId));
    await record(tx, {
      organizationId: session.organizationId, entityType: "session", entityId: sessionId, sessionId, action: done ? "attendance_done" : "attendance_reopened",
      earlierValues: { attendanceDoneAt: session.attendanceDoneAt, attendanceDoneBy: session.attendanceDoneBy }, newValues: next, actorId,
    });
  });
}

const MESSAGES_PER_DAY = 5;
const DAY = 24 * 60 * 60 * 1000;

/** E10: a coach's text to the families of everyone booked. The history holds the count; the text is only in the emails, so it goes with them. */
export async function messageRoster(sessionId: string, senderId: string, { messageId, message }: { messageId: string; message: string }): Promise<SessionMessageResult> {
  return db.transaction(async (tx) => {
    const session = await lockSession(tx, sessionId);
    const now = new Date();
    const sent = (await tx.select({ values: sessionHistory.newValues, createdAt: sessionHistory.createdAt }).from(sessionHistory)
      .where(and(eq(sessionHistory.entityId, sessionId), eq(sessionHistory.action, "message_sent"))))
      .map(({ values, createdAt }) => ({ ...(values as { messageId: string; recipients: number }), createdAt }));

    // The answer to the first try was lost. The history has no names, so whoever has no email of it was unreachable.
    const earlier = sent.find((m) => m.messageId === messageId);
    if (earlier) {
      const emails = await tx.select({ athleteId: sessionEmailOutbox.athleteId }).from(sessionEmailOutbox)
        .where(and(eq(sessionEmailOutbox.sessionId, sessionId), like(sessionEmailOutbox.dedupeKey, `message:%:${messageId}:%`)));
      const reached = new Set(emails.map((e) => e.athleteId));
      const booked = await activeBookings(tx, and(eq(sessionBookings.sessionId, sessionId), lte(sessionBookings.bookedAt, earlier.createdAt)));
      return { athletes: earlier.recipients, unreachable: booked.filter((b) => !reached.has(b.id)).map((b) => b.name) };
    }

    if (session.status === "cancelled") throw sessionCancelled();
    if (session.status !== "published") throw new SessionRuleError(409, "This session is a draft. Publish it first.");
    if (session.endsAt <= now) throw new SessionRuleError(409, "This session has ended.");
    if (!(await messageSender(tx, senderId))) throw new SessionRuleError(409, "Verify your own email address first. Families reply to it.", "sender_unverified");
    if (sent.filter((m) => m.createdAt.getTime() > now.getTime() - DAY).length >= MESSAGES_PER_DAY) {
      throw new SessionRuleError(409, `This session got ${MESSAGES_PER_DAY} messages in the last 24 hours. Try again later.`, "message_limit");
    }

    await lockAthletesOf(tx, session.organizationId, [sessionId]);
    const booked = await activeBookings(tx, eq(sessionBookings.sessionId, sessionId));
    const reachable = await reachableByMessage(tx, session.organizationId, booked.filter((b) => b.isMember && !b.deletedAt).map((b) => b.id));
    const unreachable = booked.filter((b) => !reachable.has(b.id)).map((b) => b.name);
    if (reachable.size === 0) throw new SessionRuleError(409, "Nobody can be reached, so nothing was sent.", "nobody_reachable", { unreachable });
    await queueFamilyEmails(tx, "message", session.organizationId, booked.filter((b) => reachable.has(b.id)).map((b) => ({ id: b.bookingId, athleteId: b.id, sessionId })), {
      isUrgent: () => startsWithin12Hours(session.startsAt), note: message, senderId, version: messageId,
    });
    await record(tx, {
      organizationId: session.organizationId, entityType: "session", entityId: sessionId, sessionId, action: "message_sent",
      newValues: { messageId, recipients: reachable.size }, actorId: senderId, createdAt: now,
    });
    return { athletes: reachable.size, unreachable };
  });
}

/** Every booking the athlete ever had in this organization, newest session first; also after they left */
export async function getAttendance(organizationId: string, athleteId: string): Promise<AttendanceEntry[]> {
  const booker = alias(users, "booker");
  const checker = alias(users, "checker");
  const ender = alias(users, "ender");
  const rows = await db.select({
    booking: sessionBookings,
    session: trainingSessions,
    location: sessionLocations.publicArea,
    bookedByName: booker.fullName,
    checkedInByName: checker.fullName,
    endedByName: ender.fullName,
    anyoneCheckedIn: sql<boolean>`EXISTS (SELECT 1 FROM session_bookings o WHERE o.session_id = ${trainingSessions.id} AND o.checked_in_at IS NOT NULL)`,
  })
    .from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .innerJoin(sessionLocations, eq(sessionLocations.id, trainingSessions.locationId))
    .leftJoin(booker, eq(booker.id, sessionBookings.bookedBy))
    .leftJoin(checker, eq(checker.id, sessionBookings.checkedInBy))
    .leftJoin(ender, eq(ender.id, sessionBookings.endedBy))
    .where(and(eq(sessionBookings.organizationId, organizationId), eq(sessionBookings.athleteId, athleteId)))
    .orderBy(desc(trainingSessions.startsAt), desc(sessionBookings.bookedAt));
  if (rows.length === 0 && !(await getSessionAthlete(organizationId, athleteId))) throw notFound();
  return rows.map(({ booking: b, session: s, anyoneCheckedIn, ...names }) => ({
    bookingId: b.id, sessionId: s.id, sessionName: s.name, sessionDate: s.sessionDate, startTime: s.startTime.slice(0, 5), timeZone: s.timeZone,
    outcome: attendanceOutcome({
      endReason: b.endReason, checkedIn: !!b.checkedInAt, sessionEnded: s.endsAt <= new Date(), attendanceTaken: anyoneCheckedIn || !!s.attendanceDoneAt, reply: currentReply(b, s.startsAt),
    }),
    bookedAt: b.bookedAt.toISOString(), checkedInAt: b.checkedInAt?.toISOString() ?? null, endedAt: b.endedAt?.toISOString() ?? null, ...names,
  }));
}
