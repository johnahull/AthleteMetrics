import { z } from "zod";
import { stripControlChars } from "./eval-report-config";
import { bookingEndReasonEnum, bookingOverrideEnum, bookingReplyEnum, sessionLevelEnum } from "./schema/enums";
import { isAgeOn, sessionClearance, type AgeFacts, type SessionLevel } from "./session-athletes";
import type { CoachSessionView } from "./training-sessions";

/** Bookings, roster, check-in and attendance (AM-FEAT-038) */

export type BookingOverride = (typeof bookingOverrideEnum)[number];
export type BookingEndReason = (typeof bookingEndReasonEnum)[number];
/** Whether the athlete is coming, as the family answered. A No keeps the spot. */
export type BookingReply = (typeof bookingReplyEnum)[number];

/** An answer belongs to one start time: once the session moves there is none. In SQL: currentReplySql. */
export const currentReply = (booking: { reply: BookingReply | null; replyStartsAt: Date | null }, startsAt: Date): BookingReply | null =>
  booking.replyStartsAt?.getTime() === startsAt.getTime() ? booking.reply : null;

/** What nobody can skip, the coach included (B13) */
export type BookingBlock = "needs_consent" | "needs_age_group";

/** B5 and B10 for an athlete member of the organization. A pause and another level are not blocks: a coach may accept them. */
export function bookingBlock(athlete: Parameters<typeof sessionClearance>[0]): BookingBlock | null {
  const clearance = sessionClearance({ ...athlete, pausedAt: null }); // a pause would hide the other two
  return clearance === "needs_consent" || clearance === "needs_age_group" ? clearance : null;
}

/**
 * The levels the athlete fits on that date (YYYY-MM-DD), by age only, in the order of sessionLevelEnum: at 14 both school
 * levels, at 18 high school and adult. Without a date of birth the group the coach set decides; without either, none.
 */
export function levelsOn({ birthDate, coachSetGroup }: AgeFacts, date: string): SessionLevel[] {
  if (!birthDate) return coachSetGroup === "adult" ? ["adult"] : coachSetGroup === "youth" ? ["middle_school", "high_school"] : [];
  const is = (age: number) => isAgeOn(birthDate, age, date);
  const fits: Record<SessionLevel, boolean> = { middle_school: !is(15), high_school: is(14) && !is(19), adult: is(18) };
  return sessionLevelEnum.filter((level) => fits[level]);
}

/** B2: a session takes whoever fits one of its levels. A family cannot book past it; a coach can, after confirming (wrong_level). */
export const fitsLevels = (athlete: AgeFacts, session: { sessionDate: string; levels: SessionLevel[] }): boolean =>
  levelsOn(athlete, session.sessionDate).some((level) => session.levels.includes(level));

/** B4: a parent email that is not the athlete's own */
export function hasParentEmail(athlete: { parentEmail: string | null; emails: string[] | null }): boolean {
  const normal = (email: string) => email.trim().toLowerCase();
  const parentEmail = normal(athlete.parentEmail ?? "");
  return parentEmail !== "" && !(athlete.emails ?? []).some((email) => normal(email) === parentEmail);
}

/** A1. Check-in never closes: attendance is corrected later (A4). */
export const checkInOpensAt = (startsAt: Date): Date => new Date(startsAt.getTime() - 60 * 60 * 1000);

export type AttendanceOutcome = "attended" | "not_checked_in" | "attendance_not_taken" | "upcoming" | "said_no" | BookingEndReason;

/** attendanceTaken: anyone was checked in on that session, or the coach marked attendance done (A5) */
export function attendanceOutcome(booking: {
  endReason: BookingEndReason | null; checkedIn: boolean; sessionEnded: boolean; attendanceTaken: boolean; reply?: BookingReply | null;
}): AttendanceOutcome {
  if (booking.endReason) return booking.endReason;
  if (booking.checkedIn) return "attended";
  if (!booking.sessionEnded) return "upcoming";
  if (booking.reply === "no") return "said_no";
  return booking.attendanceTaken ? "not_checked_in" : "attendance_not_taken";
}

/** accept: the warnings the coach saw and accepts */
export const addBookingSchema = z.object({
  athleteId: z.string().uuid("Choose an athlete"),
  accept: z.array(z.enum(bookingOverrideEnum)).default([]),
}).strict();
/** startsAt: the start time the family saw; the answer is refused when the session has moved since */
export const replySchema = z.object({ reply: z.enum(bookingReplyEnum), startsAt: z.string().datetime() }).strict();
export const checkInSchema = z.object({ checkedIn: z.boolean() }).strict();
export const attendanceDoneSchema = z.object({ done: z.boolean() }).strict();

export const SESSION_MESSAGE_MAX = 1000;
/** E10. messageId: made by the client, one per text, so that trying again never sends it twice */
export const sessionMessageSchema = z.object({
  messageId: z.string().uuid(),
  message: z.string().transform(stripControlChars).pipe(z.string().min(1, "Write a message").max(SESSION_MESSAGE_MAX)),
}).strict();

/** Coaches only: it has names */
export interface SessionMessageResult {
  /** The booked athletes whose family gets it */
  athletes: number;
  /** The names of the others: no verified address, or not a member any more */
  unreachable: string[];
}

/** not_a_member: left the organization after the session */
export type RosterFlag = "no_waiver" | "paused" | "no_emergency_contact" | "not_a_member" | "wrong_level" | BookingBlock;

export interface RosterAthlete {
  bookingId: string;
  athleteId: string;
  name: string;
  checkedInAt: string | null;
  reply: BookingReply | null;
  /** The levels the athlete fits on the date of the session */
  levels: SessionLevel[];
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
