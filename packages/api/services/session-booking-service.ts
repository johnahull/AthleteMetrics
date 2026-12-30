/**
 * The one place that creates and ends a session booking (AM-FEAT-038, requirements B1-B13): coaches, families,
 * programs and emails all go through it.
 *
 * bookAthlete and endBooking run in the caller's transaction, so its other writes commit or fail with them. The caller
 * checks who may act: a coach of the session's organization, the athlete, or a linked parent; and that Sessions is on.
 * The emails to the family are queued in the same transaction (session-email-service.ts); programs send their own.
 * A booking is never edited back to life: it ends with a reason, and booking again adds a row.
 * setReply is the one place that writes a later answer to "is the athlete coming?"; a No keeps the spot.
 */

import { and, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import {
  programEnrollments, sessionAthleteSettings, sessionBookings, sessionSettings, sessionStandingSpots, trainingSessions, userOrganizations, users,
} from "@shared/schema";
import { bookingBlock, currentReply, fitsLevels, hasParentEmail, type BookingBlock, type BookingEndReason, type BookingOverride, type BookingReply } from "@shared/session-bookings";
import { isAdultOn, todayIn, type AgeFacts } from "@shared/session-athletes";
import { AthleteGoneError, lockAthlete, type SessionAthlete } from "./session-athlete-service";
import { isSessionFull, lockSession, notFound, record, sessionCancelled, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { queueCoachEmails, queueFamilyEmails } from "./session-email-service";

/** email_link: whoever has the cancel link. system: no one person did it, for example consent that was revoked */
export type BookingActor = { type: "coach" | "family"; id: string } | { type: "email_link" | "system"; id: null };
type BookingRow = typeof sessionBookings.$inferSelect;

export const COACH_BLOCKED: Record<BookingBlock, string> = {
  needs_consent: "Parental consent is not confirmed for this athlete, so they cannot be booked.",
  needs_age_group: "This athlete has no date of birth. Set youth or adult on their profile first.",
};

const contactCoach = () => new SessionRuleError(409, "Contact your coach.", "contact_coach"); // C4: no reason
const started = () => new SessionRuleError(409, "This session has started.", "started");

/** lockAthlete, with an answer for the coach when the person is not (or no longer) a member */
export const lockMember = (tx: Transaction, organizationId: string, id: string) => lockAthlete(tx, { organizationId, id }).catch((error) => {
  throw error instanceof AthleteGoneError ? new SessionRuleError(404, "This person is not a member of this organization.") : error;
});

/** What a coach must accept, and a family cannot, before this athlete is booked (B2, B4, B13, C1) */
function warningsFor(session: SessionRow, athlete: SessionAthlete, full: boolean): BookingOverride[] {
  const warnings: BookingOverride[] = [];
  if (full) warnings.push("over_capacity");
  if (!fitsLevels(athlete, session)) warnings.push("wrong_level");
  if (athlete.pausedAt) warnings.push("paused");
  if (!isAdultOn(athlete, todayIn(session.timeZone)) && !hasParentEmail(athlete)) warnings.push("no_parent_email");
  return warnings;
}

/** Why a family cannot book this athlete on a published session they can see, or null. The schedule shows the same answer that booking gives. */
export function familyRefusal(session: SessionRow, athlete: SessionAthlete, full: boolean): SessionRuleError | null {
  if (session.startsAt <= new Date()) return started();
  if (session.bookingMode === "request") return new SessionRuleError(409, "Request this time on the public schedule.", "by_request");
  if (session.bookingMode !== "open") return new SessionRuleError(409, "Your coach places athletes in this session.", "coach_assigned");
  if (bookingBlock(athlete)) return contactCoach();
  if (!fitsLevels(athlete, session)) return new SessionRuleError(409, "This session is for a different level.", "wrong_level");
  const warnings = warningsFor(session, athlete, full);
  if (warnings.length === 0) return null;
  return warnings.some((w) => w !== "over_capacity") ? contactCoach() : new SessionRuleError(409, "This session is full.", "full");
}

/**
 * Books the athlete, or throws a SessionRuleError and writes nothing. The session row is locked, so of two bookings
 * for the last spot the second one sees the first (B9). A coach gets every warning at once (code needs_confirmation)
 * and repeats the call with them in `accept`; the ones that applied are stored. A family can accept none.
 * reply: a family that signs up is coming; whoever a coach places still has to answer, unless the family asked for it.
 */
export async function bookAthlete(tx: Transaction, { sessionId, athleteId, actor, accept = [], enrollmentId = null, reply = actor.type === "family" ? "yes" : null }: {
  sessionId: string; athleteId: string; actor: BookingActor & { type: "coach" | "family" }; accept?: BookingOverride[]; enrollmentId?: string | null; reply?: BookingReply | null;
}): Promise<BookingRow> {
  const session = await lockSession(tx, sessionId);
  const { organizationId } = session;
  const family = actor.type === "family";
  if (family && (session.status === "draft" || session.hidden)) throw notFound(); // a family does not learn that it exists
  if (session.status === "cancelled") throw sessionCancelled();

  const athlete = await lockMember(tx, organizationId, athleteId);
  const active = await tx.select({ athleteId: sessionBookings.athleteId }).from(sessionBookings)
    .where(and(eq(sessionBookings.sessionId, sessionId), eq(sessionBookings.status, "active")));
  if (active.some((b) => b.athleteId === athleteId)) throw new SessionRuleError(409, "The athlete is already on this session.", "already_booked");

  const full = await isSessionFull(tx, sessionId);
  const refusal = family ? familyRefusal(session, athlete, full) : null;
  if (refusal) throw refusal;
  const block = bookingBlock(athlete);
  if (block) throw new SessionRuleError(409, COACH_BLOCKED[block], block);

  const warnings = warningsFor(session, athlete, full);
  if (warnings.some((w) => !accept.includes(w))) {
    throw new SessionRuleError(409, "Confirm that you want to add this athlete.", "needs_confirmation", { warnings });
  }

  const now = new Date();
  const [booking] = await tx.insert(sessionBookings)
    .values({ organizationId, sessionId, athleteId, enrollmentId, bookedBy: actor.id, bookedAt: now, overrides: warnings, ...(reply && { reply, replyStartsAt: session.startsAt, repliedAt: now }) }).returning();
  await record(tx, {
    organizationId, entityType: "booking", entityId: booking.id, athleteId, sessionId, action: "booked",
    newValues: { status: "active", overrides: warnings, enrollmentId, ...(reply && { reply }) }, actorType: actor.type, actorId: actor.id,
  });
  // A draft is announced when it is published (M1), and an enrollment sends one email for all its dates (G6)
  if (session.status === "published" && session.startsAt > new Date() && !enrollmentId) await queueFamilyEmails(tx, "booked", organizationId, [booking]);
  return booking;
}

/** Dates the coach added the athlete to before enrolling them become part of the enrollment. The caller holds the sessions and the athlete. */
export async function adoptBookings(tx: Transaction, sessionIds: string[], athleteId: string, enrollmentId: string, actorId: string): Promise<BookingRow[]> {
  const rows = await tx.update(sessionBookings).set({ enrollmentId, updatedAt: new Date() }).where(and(
    inArray(sessionBookings.sessionId, sessionIds), eq(sessionBookings.athleteId, athleteId), eq(sessionBookings.status, "active"), isNull(sessionBookings.enrollmentId),
  )).returning();
  await record(tx, rows.map((b) => ({
    organizationId: b.organizationId, entityType: "booking" as const, entityId: b.id, athleteId, sessionId: b.sessionId, action: "enrolled",
    earlierValues: { enrollmentId: null }, newValues: { enrollmentId }, actorId,
  })));
  return rows;
}

/**
 * Saves the family's answer; false when it is the answer already. Until the start or the check-in. A program date takes Yes
 * or No; any other session only Yes, because giving up that spot is cancelling it. athleteIds: who the caller may answer
 * for, checked against the row when it is written. startsAt: the start the family saw. Does not touch
 * training_sessions.updated_at: an answer is not an edit of the session.
 */
export async function setReply(tx: Transaction, { sessionId, bookingId, athleteIds, reply, startsAt, actor }: {
  sessionId: string; bookingId: string; athleteIds: string[]; reply: BookingReply; startsAt: string; actor: BookingActor & { type: "family" | "email_link" };
}): Promise<boolean> {
  const session = await lockSession(tx, sessionId);
  if (session.status === "draft") throw notFound();
  if (session.status === "cancelled") throw sessionCancelled();
  if (session.startsAt <= new Date()) throw started();
  // The history row needs the athlete; locked before the booking, like a deletion does
  await tx.select({ id: users.id }).from(users).where(inArray(users.id, athleteIds)).orderBy(users.id).for("key share");
  const [before] = await tx.select().from(sessionBookings).where(and(
    eq(sessionBookings.id, bookingId), eq(sessionBookings.sessionId, sessionId), inArray(sessionBookings.athleteId, athleteIds), eq(sessionBookings.status, "active"),
  )).for("no key update");
  if (!before) throw new SessionRuleError(404, "The athlete is not signed up for this session any more.");
  if (before.checkedInAt) throw new SessionRuleError(409, "The athlete is already checked in. Contact your coach.", "checked_in");
  if (session.startsAt.getTime() !== Date.parse(startsAt)) throw new SessionRuleError(409, "The time of this session changed. Check the new time and answer again.", "time_changed");
  if (reply === "no" && !session.programId) throw new SessionRuleError(409, "Cancel the spot instead.", "cancel_instead");
  const earlier = currentReply(before, session.startsAt);
  if (earlier === reply) return false;

  const now = new Date();
  const next = { reply, replyStartsAt: session.startsAt };
  await tx.update(sessionBookings).set({ ...next, repliedAt: now, updatedAt: now }).where(eq(sessionBookings.id, bookingId));
  await record(tx, {
    organizationId: session.organizationId, entityType: "booking", entityId: bookingId, athleteId: before.athleteId, sessionId, action: "replied",
    earlierValues: { reply: earlier }, newValues: next, actorType: actor.type, actorId: actor.id,
  });
  if (reply === "no" && session.sessionDate === todayIn(session.timeZone)) await queueCoachEmails(tx, session.organizationId, before, "said_no", session.startsAt.toISOString()); // R5
  return true;
}

/** Ends one active booking and tells who should know. A family can cancel until the start (B6), but not a program date: there it answers No. A coach also later, as a correction. */
export async function endBooking(tx: Transaction, { sessionId, bookingId, reason, actor }: {
  sessionId: string; bookingId: string; reason: BookingEndReason; actor: BookingActor;
}): Promise<BookingRow> {
  const session = await lockSession(tx, sessionId);
  if (session.status === "cancelled") throw sessionCancelled();
  const byFamily = actor.type === "family" || actor.type === "email_link";
  if (byFamily && session.programId) throw new SessionRuleError(409, "Your place in the program stays. Answer No for this date instead.", "answer_instead");
  const hasStarted = session.startsAt <= new Date();
  if (byFamily && hasStarted) throw started();
  const where = and(eq(sessionBookings.id, bookingId), eq(sessionBookings.sessionId, sessionId), eq(sessionBookings.status, "active"));
  const [before] = await tx.select({ checkedInAt: sessionBookings.checkedInAt }).from(sessionBookings).where(where);
  if (!before) throw new SessionRuleError(404, "The athlete is not signed up for this session any more.");
  if (before.checkedInAt) throw new SessionRuleError(409, byFamily ? "The athlete is already checked in. Contact your coach." : "The athlete is checked in. Undo the check-in first.", "checked_in");
  const [ended] = await endBookings(tx, eq(sessionBookings.id, bookingId), reason, actor);
  if (!ended) throw notFound(); // the athlete left at the same moment
  if (session.status === "published" && !hasStarted) {
    if (!byFamily) await queueFamilyEmails(tx, "removed", session.organizationId, [ended]);
    if (actor.type === "email_link") await queueFamilyEmails(tx, "cancelled_by_link", session.organizationId, [ended]); // F3
    if (byFamily && session.sessionDate === todayIn(session.timeZone)) await queueCoachEmails(tx, session.organizationId, ended); // R5
  }
  return ended;
}

/** Ends the active bookings that match, with their history; queues no email. The caller holds the session row, or the athlete left. */
export async function endBookings(tx: Transaction, which: SQL | undefined, reason: BookingEndReason, actor: BookingActor): Promise<BookingRow[]> {
  const where = and(which, eq(sessionBookings.status, "active"));
  // The history rows need the athletes; locked before the bookings, like a deletion does
  await tx.select({ id: users.id }).from(users)
    .where(inArray(users.id, tx.select({ id: sessionBookings.athleteId }).from(sessionBookings).where(where)))
    .orderBy(users.id).for("key share");
  const now = new Date();
  const ended = { status: "ended", endReason: reason } as const;
  const rows = await tx.update(sessionBookings).set({ ...ended, endedAt: now, endedBy: actor.id, updatedAt: now }).where(where).returning();
  await record(tx, rows.map((b) => ({
    organizationId: b.organizationId, entityType: "booking" as const, entityId: b.id, athleteId: b.athleteId, sessionId: b.sessionId, action: "ended",
    earlierValues: { status: "active" }, newValues: ended, actorType: actor.type, actorId: actor.id,
  })));
  return rows;
}

/**
 * Ends the enrollments that are not over yet, and their weekly times: from today, or from the start when that is later.
 * Today is the first day without the athlete, although they may have trained this morning, so they can be enrolled again today.
 */
async function endEnrollments(tx: Transaction, athleteId: string, endReason: "left_organization" | "consent_revoked", organizationId: string | undefined, actor: BookingActor) {
  const rows = await tx.select({ enrollment: programEnrollments, timeZone: sessionSettings.timeZone }).from(programEnrollments)
    .leftJoin(sessionSettings, eq(sessionSettings.organizationId, programEnrollments.organizationId))
    .where(and(eq(programEnrollments.athleteId, athleteId), organizationId ? eq(programEnrollments.organizationId, organizationId) : undefined))
    .orderBy(programEnrollments.id);
  for (const { enrollment: e, timeZone } of rows) {
    const today = todayIn(timeZone ?? "UTC"); // the zone may be cleared while Sessions is off
    const endedOn = today > e.startDate ? today : e.startDate;
    if ((e.endedOn ?? e.endDate) > endedOn) await endEnrollment(tx, e, endedOn, endReason, actor);
  }
}

/** With its weekly times, not its bookings. endedOn: the first day without the athlete. */
export async function endEnrollment(tx: Transaction, e: typeof programEnrollments.$inferSelect, endedOn: string, endReason: NonNullable<typeof e.endReason>, actor: BookingActor) {
  await tx.update(programEnrollments).set({ endedOn, endReason, updatedAt: new Date() }).where(eq(programEnrollments.id, e.id));
  await closeSpots(tx, eq(sessionStandingSpots.enrollmentId, e.id), endedOn);
  await record(tx, {
    organizationId: e.organizationId, entityType: "enrollment", entityId: e.id, athleteId: e.athleteId, action: "ended",
    earlierValues: { endedOn: e.endedOn, endReason: e.endReason }, newValues: { endedOn, endReason }, actorType: actor.type, actorId: actor.id,
  });
}

/** Places in a weekly time stop on that day; one that starts later becomes empty */
export async function closeSpots(tx: Transaction, which: SQL | undefined, toDate: string) {
  await tx.update(sessionStandingSpots).set({ toDate: sql`GREATEST(${sessionStandingSpots.fromDate}, ${toDate}::date)`, updatedAt: new Date() })
    .where(and(which, or(isNull(sessionStandingSpots.toDate), gt(sessionStandingSpots.toDate, toDate))));
}

/**
 * B5 and B11: the athlete left the organization (all of them without organizationId) or has no consent any more.
 * Their program enrollments and weekly times end too. A role change is not leaving. Bookings on sessions that started
 * stay, as history. Call it in the same transaction and AFTER the write that ends the membership or consent: bookAthlete locks those rows, so a booking in progress is then committed and seen here.
 * The family gets one email per organization that lists the sessions.
 */
export async function endFutureBookings(
  tx: Transaction, athleteId: string, reason: "left_organization" | "consent_revoked", { organizationId, actorId }: { organizationId?: string; actorId?: string } = {},
): Promise<void> {
  const actor: BookingActor = actorId ? { type: "coach", id: actorId } : { type: "system", id: null };
  await endEnrollments(tx, athleteId, reason, organizationId, actor);
  const future = tx.select({ id: trainingSessions.id }).from(trainingSessions).where(gt(trainingSessions.startsAt, new Date()));
  const ended = await endBookings(tx, and(
    eq(sessionBookings.athleteId, athleteId),
    organizationId ? eq(sessionBookings.organizationId, organizationId) : undefined,
    inArray(sessionBookings.sessionId, future),
  ), reason, actor);
  if (ended.length === 0) return;
  const published = new Set((await tx.select({ id: trainingSessions.id }).from(trainingSessions)
    .where(and(inArray(trainingSessions.id, ended.map((b) => b.sessionId)), eq(trainingSessions.status, "published")))).map((s) => s.id));
  for (const id of new Set(ended.map((b) => b.organizationId))) {
    await queueFamilyEmails(tx, "removed", id, ended.filter((b) => b.organizationId === id && published.has(b.sessionId)));
  }
}

/**
 * First step of joining two accounts: waits for bookings, removals and deletions in progress of either user, so the
 * statements after it see them. NO KEY UPDATE, and the memberships at once: a removal holds a membership row and then
 * needs the user row for its history (key share), so a stronger lock or a later membership write deadlocks with it.
 */
export async function lockUsersAndMemberships(tx: Transaction, userIds: string[]) {
  const locked = await tx.select().from(users).where(inArray(users.id, userIds)).orderBy(users.id).for("no key update");
  await tx.select({ id: userOrganizations.id }).from(userOrganizations).where(inArray(userOrganizations.userId, userIds)).orderBy(userOrganizations.id).for("update");
  return locked;
}

/** Everyone with a booking on these sessions or a place in these weekly times. Waits for someone who is leaving, whose rows the caller then sees as ended. */
export async function lockAthletesOf(tx: Transaction, organizationId: string, sessionIds: string[], weeklyTimeIds: string[] = []) {
  await tx.select({ id: users.id }).from(users).innerJoin(userOrganizations, and(eq(userOrganizations.userId, users.id), eq(userOrganizations.organizationId, organizationId)))
    .where(or(
      inArray(users.id, tx.select({ id: sessionStandingSpots.athleteId }).from(sessionStandingSpots).where(inArray(sessionStandingSpots.seriesId, weeklyTimeIds))),
      inArray(users.id, tx.select({ id: sessionBookings.athleteId }).from(sessionBookings).where(and(inArray(sessionBookings.sessionId, sessionIds), eq(sessionBookings.status, "active")))),
    )).orderBy(users.id).for("share", { of: [users, userOrganizations] });
}

/** Active bookings with what decides the level, clearance and waiver, also of athletes who have left since */
export function activeBookings(executor: Transaction | typeof db, which: SQL | undefined) {
  return executor.select({
    bookingId: sessionBookings.id,
    sessionId: sessionBookings.sessionId,
    checkedInAt: sessionBookings.checkedInAt,
    checkedInBy: sessionBookings.checkedInBy,
    reply: sessionBookings.reply,
    replyStartsAt: sessionBookings.replyStartsAt,
    overrides: sessionBookings.overrides,
    id: users.id,
    name: users.fullName,
    birthDate: users.birthDate,
    birthYear: users.birthYear,
    coppaStatus: users.coppaStatus,
    deletedAt: users.deletedAt,
    pausedAt: sessionAthleteSettings.pausedAt,
    coachSetGroup: sessionAthleteSettings.coachSetGroup,
    isMember: sql<boolean>`EXISTS (SELECT 1 FROM user_organizations m WHERE m.organization_id = ${sessionBookings.organizationId} AND m.user_id = ${sessionBookings.athleteId})`,
  })
    .from(sessionBookings)
    .innerJoin(users, eq(users.id, sessionBookings.athleteId))
    .leftJoin(sessionAthleteSettings, and(
      eq(sessionAthleteSettings.organizationId, sessionBookings.organizationId), eq(sessionAthleteSettings.athleteId, sessionBookings.athleteId),
    ))
    .where(and(which, eq(sessionBookings.status, "active")))
    .orderBy(users.fullName, sessionBookings.id);
}

type LevelRule = Parameters<typeof fitsLevels>[1];
/** The booked athlete fitted before the change and does not after it. Never someone a coach added past the level. */
export const losesLevel = (booked: AgeFacts & { overrides: BookingOverride[] }, before: LevelRule, after: LevelRule): boolean =>
  !booked.overrides.includes("wrong_level") && fitsLevels(booked, before) && !fitsLevels(booked, after);
