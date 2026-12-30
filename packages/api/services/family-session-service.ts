/**
 * The session schedule as a family sees it, and their own bookings (AM-FEAT-038, requirements V1-V4, S7, B8, M5).
 *
 * athleteIds are the people the viewer may act for (familyOf); every query is limited to them. Never return another
 * athlete, how many are booked, the spots, or why an athlete is not cleared.
 * Booking and cancelling go through session-booking-service.ts.
 */

import { and, asc, desc, eq, gt, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { organizations, sessionBookings, sessionLocations, sessionSettings, trainingSessions, users } from "@shared/schema";
import type { FamilyAthlete, FamilyBooking, FamilyBookings, FamilyOutcome, FamilyPlace, FamilySchedule, FamilySession, SessionAvailability } from "@shared/family-sessions";
import { attendanceOutcome, currentReply, type AttendanceOutcome } from "@shared/session-bookings";
import { organizationsWithSessions } from "../middleware/require-sessions-enabled";
import { linkedChildren } from "../permissions/parent-middleware";
import { listSessionMemberships, waiversOnFile, type SessionAthlete } from "./session-athlete-service";
import { familyRefusal } from "./session-booking-service";
import { isFull, type SessionRow } from "./session-changes";
import { hhmm } from "./training-session-service";

type BookingRow = typeof sessionBookings.$inferSelect;

/** The viewer and their linked children: active link and verified email, read on every request. No other role counts. */
export const familyOf = async (viewer: { id: string }): Promise<string[]> => [viewer.id, ...(await linkedChildren(viewer))];

const isActive = eq(sessionBookings.status, "active");
/** The coach cancelled the session while the athlete was booked */
const wasCancelledOn = eq(sessionBookings.endReason, "session_cancelled");

/** M1: coaches only, until it is published. A draft that was cancelled was never announced either. */
const neverPublished = sql`(${trainingSessions.status} = 'draft' OR EXISTS (
  SELECT 1 FROM session_history h WHERE h.session_id = ${trainingSessions.id} AND h.action = 'cancelled' AND h.earlier_values->>'status' = 'draft'))`;

/** The spot ended while the session was still a draft. Both times are the database's own. */
const endedInDraft = sql`EXISTS (
  SELECT 1 FROM session_history p JOIN session_history e ON e.entity_id = ${sessionBookings.id} AND e.action = 'ended' AND e.created_at < p.created_at
  WHERE p.session_id = ${trainingSessions.id} AND p.entity_type = 'session' AND p.action = 'published')`;

export const familyOutcome = (outcome: AttendanceOutcome): FamilyOutcome => {
  switch (outcome) {
    case "removed_by_coach": case "times_changed": case "left_organization": case "consent_revoked": return "no_longer_booked";
    default: return outcome;
  }
};

/** Until the start, unless the coach checked the athlete in. The same rule for an answer and for cancelling (B6). */
export const canReply = (session: SessionRow, booking: BookingRow) =>
  session.status === "published" && booking.status === "active" && !booking.checkedInAt && session.startsAt > new Date();

/** A program date has a Yes and a No instead */
const canCancel = (session: SessionRow, booking: BookingRow) => !session.programId && canReply(session, booking);

const viewAthlete = (viewerId: string, { id, name }: { id: string; name: string }): FamilyAthlete => ({ id, name, isSelf: id === viewerId });
/** The viewer first, then by name */
const familyOrder = (a: FamilyAthlete, b: FamilyAthlete) => Number(b.isSelf) - Number(a.isSelf) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const when = (s: SessionRow) => ({ sessionDate: s.sessionDate, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime), timeZone: s.timeZone, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() });

/** Of a session that is still ahead */
export function bookingAvailability(bookingMode: SessionRow["bookingMode"], full: boolean) {
  switch (bookingMode) {
    case "open": return full ? "full" : "open";
    case "request": return full ? "unavailable" : "request";
    case "coach_assigned": return "coach_placement";
  }
}

function availabilityOf(session: SessionRow, full: boolean): SessionAvailability {
  if (session.status === "cancelled") return "cancelled";
  if (session.startsAt <= new Date()) return "started";
  return bookingAvailability(session.bookingMode, full);
}

/** Sessions the family may see: published and not hidden, or one of theirs is or was on it (S7, M5) */
async function selectSessions(athletes: SessionAthlete[], which: SQL | undefined): Promise<FamilySession[]> {
  const theirs = (condition: SQL) => inArray(trainingSessions.id, db.select({ id: sessionBookings.sessionId }).from(sessionBookings)
    .where(and(inArray(sessionBookings.athleteId, athletes.map((a) => a.id)), condition)));
  const rows = await db.select({
    session: trainingSessions,
    area: sessionLocations.publicArea,
    address: sessionLocations.address,
    mapUrl: sessionLocations.mapUrl,
    full: isFull(),
  })
    .from(trainingSessions).innerJoin(sessionLocations, eq(sessionLocations.id, trainingSessions.locationId))
    .where(and(
      which,
      inArray(trainingSessions.organizationId, [...new Set(athletes.map((a) => a.organizationId))]),
      sql`NOT ${neverPublished}`,
      or(
        and(eq(trainingSessions.status, "published"), or(eq(trainingSessions.hidden, false), theirs(isActive))),
        and(eq(trainingSessions.status, "cancelled"), theirs(wasCancelledOn)),
      ),
    ))
    .orderBy(asc(trainingSessions.startsAt), asc(trainingSessions.name), asc(trainingSessions.id));
  if (rows.length === 0) return [];

  const bookings = await db.select().from(sessionBookings).where(and(
    inArray(sessionBookings.sessionId, rows.map((r) => r.session.id)), inArray(sessionBookings.athleteId, athletes.map((a) => a.id)), or(isActive, wasCancelledOn),
  ));
  const onFile = new Map<string, Set<string>>();
  for (const organizationId of new Set(rows.map((r) => r.session.organizationId))) {
    onFile.set(organizationId, await waiversOnFile(db, organizationId, athletes.filter((a) => a.organizationId === organizationId)));
  }

  return rows.map(({ session: s, area, address, mapUrl, full }) => {
    const places = athletes.filter((a) => a.organizationId === s.organizationId).flatMap((athlete): FamilyPlace[] => {
      const booking = bookings.find((b) => b.sessionId === s.id && b.athleteId === athlete.id);
      const active = booking?.status === "active";
      if (!booking && (s.hidden || s.status === "cancelled")) return []; // a child who is not on it is not offered it
      const refusal = active || s.status === "cancelled" ? null : familyRefusal(s, athlete, full);
      return [{
        athleteId: athlete.id, bookingId: active ? booking.id : null, canCancel: active && canCancel(s, booking),
        reply: active ? currentReply(booking, s.startsAt) : null, canReply: active && canReply(s, booking),
        refusal: refusal && { code: refusal.code, message: refusal.message },
        needsWaiver: active && !onFile.get(s.organizationId)!.has(athlete.id),
      }];
    });
    const isBooked = places.some((p) => p.bookingId);
    return {
      id: s.id, organizationId: s.organizationId, name: s.name, focus: s.focus, levels: s.levels, ...when(s),
      area, address: isBooked ? address : null, mapUrl: isBooked ? mapUrl : null, availability: availabilityOf(s, full), programDate: !!s.programId, places,
    };
  });
}

/** Undefined when none of them is a member of an organization with Sessions on. sessionId: only that one, also after it started. */
export async function getSchedule(viewerId: string, athleteIds: string[], sessionId?: string): Promise<FamilySchedule | undefined> {
  const athletes = await listSessionMemberships(athleteIds);
  if (athletes.length === 0) return undefined;
  const now = new Date();
  const sessions = await selectSessions(athletes, sessionId ? eq(trainingSessions.id, sessionId) : or(
    gt(trainingSessions.startsAt, now),
    // Under way: only for whoever is on it
    and(gt(trainingSessions.endsAt, now), inArray(trainingSessions.id, db.select({ id: sessionBookings.sessionId }).from(sessionBookings)
      .where(and(inArray(sessionBookings.athleteId, athleteIds), isActive)))),
  ));
  const organizationIds = new Set(sessionId ? sessions.map((s) => s.organizationId) : athletes.map((a) => a.organizationId));
  const rows = organizationIds.size === 0 ? [] : await db.select({
    id: organizations.id, name: organizations.name, contactNumber: sessionSettings.contactNumber, messageFull: sessionSettings.messageFull, waiverUrl: sessionSettings.waiverUrl,
  })
    .from(organizations).innerJoin(sessionSettings, eq(sessionSettings.organizationId, organizations.id))
    .where(inArray(organizations.id, [...organizationIds])).orderBy(asc(organizations.name), asc(organizations.id));
  const people = new Map(athletes.filter((a) => organizationIds.has(a.organizationId)).map((a) => [a.id, viewAthlete(viewerId, a)]));
  return { athletes: [...people.values()].sort(familyOrder), organizations: rows, sessions };
}

/** Every session one of them is or was on, once per session, with the last thing that happened. Also after they left the organization (B11). */
export async function getFamilyBookings(viewerId: string, athleteIds: string[]): Promise<FamilyBookings | undefined> {
  const rows = await db.selectDistinctOn([sessionBookings.athleteId, sessionBookings.sessionId], {
    booking: sessionBookings,
    session: trainingSessions,
    athlete: { id: users.id, name: users.fullName },
    organizationName: organizations.name,
    area: sessionLocations.publicArea,
    address: sessionLocations.address,
    mapUrl: sessionLocations.mapUrl,
    anyoneCheckedIn: sql<boolean>`EXISTS (SELECT 1 FROM session_bookings o WHERE o.session_id = ${trainingSessions.id} AND o.checked_in_at IS NOT NULL)`,
  })
    .from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .innerJoin(sessionLocations, eq(sessionLocations.id, trainingSessions.locationId))
    .innerJoin(organizations, eq(organizations.id, sessionBookings.organizationId))
    .innerJoin(users, eq(users.id, sessionBookings.athleteId))
    .where(and(inArray(sessionBookings.athleteId, athleteIds), inArray(sessionBookings.organizationId, organizationsWithSessions()), sql`NOT ${neverPublished}`, sql`NOT ${endedInDraft}`))
    // An active booking is always the last one
    .orderBy(sessionBookings.athleteId, sessionBookings.sessionId, asc(sessionBookings.status), desc(sessionBookings.bookedAt));
  const members = await listSessionMemberships(athleteIds);
  const people = new Map([...members, ...rows.map((r) => r.athlete)].map((a) => [a.id, viewAthlete(viewerId, a)]));
  if (people.size === 0) return undefined;

  const now = new Date();
  rows.sort((a, b) => a.session.startsAt.getTime() - b.session.startsAt.getTime() || a.session.id.localeCompare(b.session.id));
  const view = ({ booking: b, session: s, organizationName, area, address, mapUrl, anyoneCheckedIn }: (typeof rows)[number]): FamilyBooking => ({
    bookingId: b.id, sessionId: s.id, organizationName, name: s.name, focus: s.focus, ...when(s), area, address: b.status === "active" ? address : null, mapUrl: b.status === "active" ? mapUrl : null,
    outcome: familyOutcome(attendanceOutcome({ endReason: b.endReason, checkedIn: !!b.checkedInAt, sessionEnded: s.endsAt <= now, attendanceTaken: anyoneCheckedIn || !!s.attendanceDoneAt, reply: currentReply(b, s.startsAt) })),
    coachAssigned: s.bookingMode !== "open", canCancel: canCancel(s, b),
    programDate: !!s.programId, reply: currentReply(b, s.startsAt), canReply: canReply(s, b),
  });
  return {
    athletes: [...people.values()].sort(familyOrder).map((athlete) => {
      const own = rows.filter((r) => r.athlete.id === athlete.id);
      return {
        ...athlete,
        // S7: whoever is off the roster does not follow the session any more, until it is over
        upcoming: own.filter((r) => r.session.endsAt > now && (r.booking.status === "active" || r.booking.endReason === "session_cancelled")).map(view),
        past: own.filter((r) => r.session.endsAt <= now).reverse().map(view),
      };
    }),
  };
}

/** The organization of a session that is not a secret from every family: a draft, a cancelled draft or a hidden one. bookAthlete checks again under its lock. */
export async function bookableOrganizationId(sessionId: string): Promise<string | undefined> {
  const [row] = await db.select({ organizationId: trainingSessions.organizationId }).from(trainingSessions)
    .where(and(eq(trainingSessions.id, sessionId), eq(trainingSessions.hidden, false), sql`NOT ${neverPublished}`));
  return row?.organizationId;
}

/** The booking, unless the family does not know its session (a draft, also a cancelled one) */
export async function findBooking(bookingId: string) {
  const [row] = await db.select({ organizationId: sessionBookings.organizationId, sessionId: sessionBookings.sessionId, athleteId: sessionBookings.athleteId })
    .from(sessionBookings).innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .where(and(eq(sessionBookings.id, bookingId), sql`NOT ${neverPublished}`));
  return row;
}
