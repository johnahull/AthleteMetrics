/**
 * The one place that creates and ends a session booking (AM-FEAT-038, requirements B1-B13): coaches, families,
 * programs and emails all go through it.
 *
 * bookAthlete and endBooking run in the caller's transaction, so its other writes commit or fail with them. The caller
 * checks who may act: a coach of the session's organization, the athlete, or a linked parent; and that Sessions is on.
 * The emails to the family are queued in the same transaction (session-email-service.ts); programs send their own.
 * A booking is never edited back to life: it ends with a reason, and booking again adds a row.
 */

import { and, eq, gt, inArray, type SQL } from "drizzle-orm";
import { db } from "../db";
import { sessionAthleteSettings, sessionBookings, trainingSessions, userOrganizations, users } from "@shared/schema";
import { bookingBlock, hasParentEmail, type BookingBlock, type BookingEndReason, type BookingOverride } from "@shared/session-bookings";
import { isAdultOn, todayIn } from "@shared/session-athletes";
import { AthleteGoneError, lockAthlete } from "./session-athlete-service";
import { lockSession, notFound, record, sessionCancelled, SessionRuleError, type Transaction } from "./session-changes";
import { queueCoachEmails, queueFamilyEmails } from "./session-email-service";

/** email_link: whoever has the cancel link. system: no one person did it, for example consent that was revoked */
export type BookingActor = { type: "coach" | "family"; id: string } | { type: "email_link" | "system"; id: null };
type BookingRow = typeof sessionBookings.$inferSelect;

const COACH_BLOCKED: Record<BookingBlock, string> = {
  needs_consent: "Parental consent is not confirmed for this athlete, so they cannot be booked.",
  needs_age_group: "This athlete has no date of birth. Set youth or adult on their profile first.",
  wrong_age_group: "This session is for a different age group than the athlete is in on that date.",
};

const contactCoach = () => new SessionRuleError(409, "Contact your coach.", "contact_coach"); // C4: no reason
const started = () => new SessionRuleError(409, "This session has started.", "started");

/**
 * Books the athlete, or throws a SessionRuleError and writes nothing. The session row is locked, so of two bookings
 * for the last spot the second one sees the first (B9). A coach gets every warning at once (code needs_confirmation)
 * and repeats the call with them in `accept`; the ones that applied are stored. A family can accept none.
 */
export async function bookAthlete(tx: Transaction, { sessionId, athleteId, actor, accept = [], enrollmentId = null }: {
  sessionId: string; athleteId: string; actor: BookingActor & { type: "coach" | "family" }; accept?: BookingOverride[]; enrollmentId?: string | null;
}): Promise<BookingRow> {
  const session = await lockSession(tx, sessionId);
  const { organizationId } = session;
  const family = actor.type === "family";
  if (family && (session.status === "draft" || session.hidden)) throw notFound(); // a family does not learn that it exists
  if (session.status === "cancelled") throw sessionCancelled();
  if (family && session.startsAt <= new Date()) throw started();
  if (family && session.bookingMode !== "open") throw new SessionRuleError(409, "Your coach places athletes in this session.", "coach_assigned");

  const athlete = await lockAthlete(tx, { organizationId, id: athleteId }).catch((error) => {
    throw error instanceof AthleteGoneError ? new SessionRuleError(404, "This person is not an athlete of this organization.") : error;
  });
  const active = await tx.select({ athleteId: sessionBookings.athleteId }).from(sessionBookings)
    .where(and(eq(sessionBookings.sessionId, sessionId), eq(sessionBookings.status, "active")));
  if (active.some((b) => b.athleteId === athleteId)) throw new SessionRuleError(409, "The athlete is already booked on this session.", "already_booked");

  const block = bookingBlock(athlete, session);
  if (block && family) throw block === "wrong_age_group" ? new SessionRuleError(409, "This session is for a different age group.", block) : contactCoach();
  if (block) throw new SessionRuleError(409, COACH_BLOCKED[block], block);

  const warnings: BookingOverride[] = [];
  if (active.length >= session.spots) warnings.push("over_capacity");
  if (athlete.pausedAt) warnings.push("paused");
  if (!isAdultOn(athlete, todayIn(session.timeZone)) && !hasParentEmail(athlete)) warnings.push("no_parent_email");
  if (family && warnings.length > 0) {
    throw warnings.some((w) => w !== "over_capacity") ? contactCoach() : new SessionRuleError(409, "This session is full.", "full");
  }
  if (warnings.some((w) => !accept.includes(w))) {
    throw new SessionRuleError(409, "Confirm that you want to add this athlete.", "needs_confirmation", { warnings });
  }

  const [booking] = await tx.insert(sessionBookings)
    .values({ organizationId, sessionId, athleteId, enrollmentId, bookedBy: actor.id, bookedAt: new Date(), overrides: warnings }).returning();
  await record(tx, {
    organizationId, entityType: "booking", entityId: booking.id, athleteId, sessionId, action: "booked",
    newValues: { status: "active", overrides: warnings, enrollmentId }, actorType: actor.type, actorId: actor.id,
  });
  // A draft is announced when it is published (M1), and an enrollment sends one email for all its dates (G6)
  if (session.status === "published" && session.startsAt > new Date() && !enrollmentId) await queueFamilyEmails(tx, "booked", organizationId, [booking]);
  return booking;
}

/** Ends one active booking and tells who should know. A family can cancel until the start (B6); a coach also later, as a correction. */
export async function endBooking(tx: Transaction, { sessionId, bookingId, reason, actor }: {
  sessionId: string; bookingId: string; reason: BookingEndReason; actor: BookingActor;
}): Promise<BookingRow> {
  const session = await lockSession(tx, sessionId);
  if (session.status === "cancelled") throw sessionCancelled();
  const byFamily = actor.type === "family" || actor.type === "email_link";
  const hasStarted = session.startsAt <= new Date();
  if (byFamily && hasStarted) throw started();
  const where = and(eq(sessionBookings.id, bookingId), eq(sessionBookings.sessionId, sessionId), eq(sessionBookings.status, "active"));
  const [before] = await tx.select({ checkedInAt: sessionBookings.checkedInAt }).from(sessionBookings).where(where);
  if (!before) throw new SessionRuleError(404, "The athlete is not booked on this session any more.");
  if (before.checkedInAt) throw new SessionRuleError(409, "The athlete is checked in. Undo the check-in first.", "checked_in");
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
 * B5 and B11: the athlete left the organization (all of them without organizationId) or has no consent any more.
 * Bookings on sessions that started stay, as history. Call it in the same transaction and AFTER the write that ends
 * the membership or consent: bookAthlete locks those rows, so a booking in progress is then committed and seen here.
 * The family gets one email per organization that lists the sessions.
 */
export async function endFutureBookings(
  tx: Transaction, athleteId: string, reason: "left_organization" | "consent_revoked", { organizationId, actorId }: { organizationId?: string; actorId?: string } = {},
): Promise<void> {
  const future = tx.select({ id: trainingSessions.id }).from(trainingSessions).where(gt(trainingSessions.startsAt, new Date()));
  const ended = await endBookings(tx, and(
    eq(sessionBookings.athleteId, athleteId),
    organizationId ? eq(sessionBookings.organizationId, organizationId) : undefined,
    inArray(sessionBookings.sessionId, future),
  ), reason, actorId ? { type: "coach", id: actorId } : { type: "system", id: null });
  if (ended.length === 0) return;
  const published = new Set((await tx.select({ id: trainingSessions.id }).from(trainingSessions)
    .where(and(inArray(trainingSessions.id, ended.map((b) => b.sessionId)), eq(trainingSessions.status, "published")))).map((s) => s.id));
  for (const id of new Set(ended.map((b) => b.organizationId))) {
    await queueFamilyEmails(tx, "removed", id, ended.filter((b) => b.organizationId === id && published.has(b.sessionId)));
  }
}

/**
 * After a merge or a role repair: ends them in every organization where the user is a coach, an admin or no member.
 * The membership rows are locked, so a role change or removal in progress is either seen here or sees these bookings.
 */
export async function endFutureBookingsWhereNotAthlete(tx: Transaction, athleteId: string): Promise<void> {
  const memberships = await tx.select({ organizationId: userOrganizations.organizationId, role: userOrganizations.role })
    .from(userOrganizations).where(eq(userOrganizations.userId, athleteId)).for("share");
  const athleteIn = new Set(memberships.filter((m) => m.role === "athlete").map((m) => m.organizationId));
  const booked = await tx.select({ organizationId: sessionBookings.organizationId }).from(sessionBookings)
    .where(and(eq(sessionBookings.athleteId, athleteId), eq(sessionBookings.status, "active")));
  for (const organizationId of new Set(booked.map((b) => b.organizationId))) {
    if (!athleteIn.has(organizationId)) await endFutureBookings(tx, athleteId, "left_organization", { organizationId });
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

/** Active bookings with what decides the age group, clearance and waiver, also of athletes who have left since */
export function activeBookings(executor: Transaction | typeof db, which: SQL | undefined) {
  return executor.select({
    bookingId: sessionBookings.id,
    sessionId: sessionBookings.sessionId,
    checkedInAt: sessionBookings.checkedInAt,
    checkedInBy: sessionBookings.checkedInBy,
    id: users.id,
    name: users.fullName,
    birthDate: users.birthDate,
    birthYear: users.birthYear,
    coppaStatus: users.coppaStatus,
    deletedAt: users.deletedAt,
    pausedAt: sessionAthleteSettings.pausedAt,
    coachSetGroup: sessionAthleteSettings.coachSetGroup,
    role: userOrganizations.role,
  })
    .from(sessionBookings)
    .innerJoin(users, eq(users.id, sessionBookings.athleteId))
    .leftJoin(sessionAthleteSettings, and(
      eq(sessionAthleteSettings.organizationId, sessionBookings.organizationId), eq(sessionAthleteSettings.athleteId, sessionBookings.athleteId),
    ))
    .leftJoin(userOrganizations, and(
      eq(userOrganizations.organizationId, sessionBookings.organizationId), eq(userOrganizations.userId, sessionBookings.athleteId),
    ))
    .where(and(which, eq(sessionBookings.status, "active")))
    .orderBy(users.fullName, sessionBookings.id);
}
