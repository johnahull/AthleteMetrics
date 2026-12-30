import { format } from "date-fns";
import type { FamilyOutcome } from "@shared/family-sessions";
import type { SessionLevel } from "@shared/session-athletes";
import type { BookingReply } from "@shared/session-bookings";
import type { CoachSessionView, SessionLocationView } from "@shared/training-sessions";
import { TIMEZONES } from "@/lib/timezones";
import { toCalendarDate } from "@/utils/date-utils";

/** Dates and times of sessions (AM-FEAT-038): a session has a local date (YYYY-MM-DD) and times (HH:MM) in its own zone */

export const day = (date: string, pattern: string) => format(toCalendarDate(date)!, pattern);
/** 0 = Sunday */
export const weekday = (dayOfWeek: number) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dayOfWeek];
export const clock = (time: string) => format(new Date(`2000-01-01T${time}`), "h:mm a");
export const zoneName = (zone: string) => TIMEZONES.find((tz) => tz.value === zone)?.label ?? zone;

/** " (Central Time)" when the viewer's device is in another zone, else nothing */
export const zoneNote = (zone: string) => (Intl.DateTimeFormat().resolvedOptions().timeZone === zone ? "" : ` (${zoneName(zone)})`);

export const LEVEL: Record<SessionLevel, string> = { middle_school: "Middle school", high_school: "High school", adult: "Adult" };
/** "High school, Adult" */
export const levelsText = (levels: SessionLevel[]) => levels.map((level) => LEVEL[level]).join(", ");
const shortLink = (url: string) => { const link = url.replace(/^https?:\/\/(www\.)?/, ""); return link.length > 40 ? `${link.slice(0, 40)}…` : link; };
/** A saved location in one line, for coaches. Without an address, its link tells it from another one in the same city. */
export const locationName = (l: SessionLocationView) => `${l.publicArea}, ${l.address ?? shortLink(l.mapUrl!)}`;

/** What became of a spot, in words for the family */
export const FAMILY_OUTCOME: Record<FamilyOutcome, string> = {
  upcoming: "Signed up", attended: "Attended", not_checked_in: "Not attended", attendance_not_taken: "Attendance not taken", said_no: "Said no",
  session_cancelled: "Cancelled by coach", cancelled_by_family: "Cancelled by family", no_longer_booked: "No longer signed up",
};
export const FAMILY_REPLY: Record<BookingReply, string> = { yes: "Attending", no: "Not attending" };
/** "6 yes · 2 no · 3 no reply", for coaches */
export const repliesText = ({ yes, no, none }: CoachSessionView["replies"]) => `${yes} yes · ${no} no · ${none} no reply`;

/** An instant as a clock time in the session's zone, with the date when asked */
export const instantIn = (instant: string, timeZone: string, withDate = false) =>
  new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", ...(withDate && { month: "short", day: "numeric" }) })
    .format(new Date(instant)).replace(/\u202f/g, " ");
