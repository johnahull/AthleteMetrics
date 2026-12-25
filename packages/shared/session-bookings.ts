import { z } from "zod";
import { bookingEndReasonEnum, bookingOverrideEnum } from "./schema/enums";
import { isAdultOn, sessionClearance, type SessionAgeGroup } from "./session-athletes";
import type { CoachSessionView } from "./training-sessions";

/** Bookings, roster, check-in and attendance (AM-FEAT-038) */

export type BookingOverride = (typeof bookingOverrideEnum)[number];
export type BookingEndReason = (typeof bookingEndReasonEnum)[number];

/** What nobody can skip, the coach included (B13) */
export type BookingBlock = "needs_consent" | "needs_age_group" | "wrong_age_group";

/** B2, B5 and B10 for an athlete member of the organization on one session. A pause is not a block: a coach may accept it. */
export function bookingBlock(
  athlete: Parameters<typeof sessionClearance>[0],
  session: { sessionDate: string; ageGroup: SessionAgeGroup },
): BookingBlock | null {
  const clearance = sessionClearance({ ...athlete, pausedAt: null }); // a pause would hide the other two
  if (clearance === "needs_consent" || clearance === "needs_age_group") return clearance;
  return isAdultOn(athlete, session.sessionDate) === (session.ageGroup === "adult") ? null : "wrong_age_group";
}

/** B4: a parent email that is not the athlete's own */
export function hasParentEmail(athlete: { parentEmail: string | null; emails: string[] | null }): boolean {
  const normal = (email: string) => email.trim().toLowerCase();
  const parentEmail = normal(athlete.parentEmail ?? "");
  return parentEmail !== "" && !(athlete.emails ?? []).some((email) => normal(email) === parentEmail);
}

/** A1. Check-in never closes: attendance is corrected later (A4). */
export const checkInOpensAt = (startsAt: Date): Date => new Date(startsAt.getTime() - 60 * 60 * 1000);

export type AttendanceOutcome = "attended" | "not_checked_in" | "attendance_not_taken" | "upcoming" | BookingEndReason;

/** attendanceTaken: anyone was checked in on that session, or the coach marked attendance done (A5) */
export function attendanceOutcome(booking: {
  endReason: BookingEndReason | null; checkedIn: boolean; sessionEnded: boolean; attendanceTaken: boolean;
}): AttendanceOutcome {
  if (booking.endReason) return booking.endReason;
  if (booking.checkedIn) return "attended";
  if (!booking.sessionEnded) return "upcoming";
  return booking.attendanceTaken ? "not_checked_in" : "attendance_not_taken";
}

/** accept: the warnings the coach saw and accepts */
export const addBookingSchema = z.object({
  athleteId: z.string().uuid("Choose an athlete"),
  accept: z.array(z.enum(bookingOverrideEnum)).default([]),
}).strict();
export const checkInSchema = z.object({ checkedIn: z.boolean() }).strict();
export const attendanceDoneSchema = z.object({ done: z.boolean() }).strict();

/** not_a_member: left the organization after the session */
export type RosterFlag = "no_waiver" | "paused" | "no_emergency_contact" | "not_a_member" | BookingBlock;

export interface RosterAthlete {
  bookingId: string;
  athleteId: string;
  name: string;
  checkedInAt: string | null;
  flags: RosterFlag[];
  /** False for someone who left, and for a viewer's own row when they are not known to be an adult */
  canMarkWaiver: boolean;
}

/** Coaches only. Never send this to a family: it has other athletes' names. */
export interface SessionRoster {
  session: CoachSessionView;
  checkInOpensAt: string;
  checkInOpen: boolean;
  waiverRequired: boolean;
  /** The current version, sent back with a waiver tick */
  waiverVersion: number;
  attendanceDoneAt: string | null;
  athletes: RosterAthlete[];
}

export interface AttendanceEntry {
  bookingId: string;
  sessionId: string;
  sessionName: string;
  sessionDate: string;
  startTime: string;
  timeZone: string;
  /** The public area */
  location: string;
  outcome: AttendanceOutcome;
  bookedAt: string;
  bookedByName: string | null;
  checkedInAt: string | null;
  checkedInByName: string | null;
  endedAt: string | null;
  endedByName: string | null;
}
