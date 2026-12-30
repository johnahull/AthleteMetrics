/**
 * What a family sees of the session schedule (AM-FEAT-038): the athlete, or a linked parent. These types hold no names
 * of other athletes and no numbers booked (V3), and the address and map link only of a booked session (B8).
 */

import type { SessionLevel } from "./session-athletes";
import type { AttendanceOutcome, BookingReply } from "./session-bookings";

/** Someone the viewer may book for */
export interface FamilyAthlete {
  id: string;
  name: string;
  isSelf: boolean;
}

export type SessionAvailability = "open" | "full" | "coach_placement" | "request" | "unavailable" | "started" | "cancelled";

/** One of the viewer's athletes on one session */
export interface FamilyPlace {
  athleteId: string;
  /** Null when not booked */
  bookingId: string | null;
  canCancel: boolean;
  reply: BookingReply | null;
  canReply: boolean;
  /** Why the athlete cannot be booked, in words for the family. Null when booked or bookable. */
  refusal: { code?: string; message: string } | null;
  /** Booked, without a waiver on file */
  needsWaiver: boolean;
}

export interface FamilySession {
  id: string;
  organizationId: string;
  name: string;
  focus: string | null;
  /** Who the session is for, never the level of an athlete */
  levels: SessionLevel[];
  sessionDate: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  startsAt: string;
  endsAt: string;
  /** The public area */
  area: string;
  address: string | null;
  mapUrl: string | null;
  availability: SessionAvailability;
  /** Yes or No, and no cancelling; any other session: Yes or cancel the spot */
  programDate: boolean;
  places: FamilyPlace[];
}

export interface FamilyOrganization {
  id: string;
  name: string;
  contactNumber: string | null;
  messageFull: string;
  waiverUrl: string | null;
}

export interface FamilySchedule {
  athletes: FamilyAthlete[];
  organizations: FamilyOrganization[];
  /** In date order */
  sessions: FamilySession[];
}

/** Why a coach or the system ended a spot is for the coach to tell */
export type FamilyOutcome = Exclude<AttendanceOutcome, "removed_by_coach" | "times_changed" | "left_organization" | "consent_revoked"> | "no_longer_booked";

export interface FamilyBooking {
  bookingId: string;
  sessionId: string;
  organizationName: string;
  name: string;
  sessionDate: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  startsAt: string;
  endsAt: string;
  focus: string | null;
  area: string;
  address: string | null;
  mapUrl: string | null;
  outcome: FamilyOutcome;
  /** Only the coach can give the spot back (B12) */
  coachAssigned: boolean;
  canCancel: boolean;
  programDate: boolean;
  reply: BookingReply | null;
  canReply: boolean;
}

/** One date behind a link in an email, signed out. No address: an email can be forwarded. */
export interface LinkedDate {
  bookingId: string;
  session: string;
  /** "Thursday, January 7, 5:00 PM to 6:00 PM (Central Time)" */
  when: string;
  startsAt: string;
  programDate: boolean;
  reply: BookingReply | null;
  canReply: boolean;
  /** The spot ended */
  ended: FamilyOutcome | null;
}
export interface LinkedDates {
  /** First name */
  athlete: string;
  dates: LinkedDate[];
}

/** "My sessions": what is ahead first, then what is past, newest first */
export interface FamilyBookings {
  athletes: Array<FamilyAthlete & { upcoming: FamilyBooking[]; past: FamilyBooking[] }>;
}
