/**
 * Session emails (AM-FEAT-038, requirements E1-E7, E9, E10, M1, M7, R5).
 *
 * A change queues its emails in its own transaction (queueFamilyEmails, queueCoachEmails); the job queues the day-before
 * reminders (queueReminderEmails). A row holds only ids and what cannot be read later (the earlier time and place, the
 * coach's line); jobs/session-email-job.ts sends it at send_at.
 * The text is made then, from what is true at that moment, so an email held for the night never says something old; one
 * that is no longer true is dropped. Never put medical notes, an emergency contact or, to a family, a name in an email.
 *
 * At most once: a row is claimed (gave_up_at is set) in a committed transaction before it is sent, so a second server
 * skips it. A refused email, and one whose server stopped halfway, is tried again with the same key while the provider
 * remembers that key (24 hours): it sends one email per key.
 *
 * Only to a verified address (verified-address.ts), checked when it is sent; anyone else gets nothing.
 *
 * A coach's message (E10) is free text to a child, so its rules are stricter: a minor's copy goes out only after the parent's,
 * and the account of the athlete or of another minor, or a request the athlete made, never proves the parent address.
 */

import crypto from "crypto";
import { and, asc, eq, inArray, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  organizations, sessionAthleteSettings, sessionBookings, sessionCancelTokens, sessionEmailOutbox, sessionLocations, sessionSettings, trainingPrograms, trainingSessions,
  userOrganizations, users,
} from "@shared/schema";
import { COPPA_AGE_THRESHOLD, birthYearProvesAge, isUnder13OrUnknownDob } from "@shared/coppa-utils";
import { isAdultOn, todayIn } from "@shared/session-athletes";
import { isPlaceholderEmail } from "@shared/email-utils";
import { googleCalendarUrl, sessionCalendarEntry } from "@shared/session-calendar";
import { addDays } from "@shared/training-sessions";
import { hashToken } from "../lib/token-hash";
import { hasOrgRole } from "../permissions/measurement-helpers";
import { emailService, type SessionEmailContent } from "./email-service";
import { waiversOnFile } from "./session-athlete-service";
import type { Transaction } from "./session-changes";
import { firstVerifiedAddress } from "./verified-address";

type FamilyEmailKind = "booked" | "enrolled" | "times_changed" | "changed" | "repeat_changed" | "cancelled" | "removed" | "cancelled_by_link" | "reminder" | "message";
type Recipient = "parent" | "athlete" | "coach";
/** What a change replaced; the instants are left out when only the address or map link of a location changed */
interface Earlier { startsAt?: string; endsAt?: string; address: string | null; mapUrl: string | null }
interface Payload {
  to: Recipient;
  bookingIds: string[];
  /** Also to the athlete at night: a change to a session that starts within 12 hours (E7) */
  urgent?: boolean;
  earlier?: Earlier;
  note?: string;
  /** The coach who wrote the message (E10) */
  senderId?: string;
}
type OutboxRow = typeof sessionEmailOutbox.$inferSelect;
type BookingRef = Pick<typeof sessionBookings.$inferSelect, "id" | "athleteId" | "sessionId">;

const MAX_ATTEMPTS = 6;
/** Above this many dates an email has one link to the app instead: Gmail cuts off long emails, with their cancel links */
const MAX_CALENDAR_LINKS = 30;
const HOUR = 60 * 60 * 1000;
/** last_error of a claimed row until its result is stored */
const INTERRUPTED = "Sending was interrupted";
const TAKE_OVER_AFTER = 10 * 60 * 1000;

export const startsWithin12Hours = (startsAt: Date): boolean => startsAt.getTime() - Date.now() <= 12 * HOUR;

// Time

/** Local date (YYYY-MM-DD) and time (HH:MM:SS) */
const localParts = (at: Date, timeZone: string) => {
  const part = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at).map((p) => [p.type, p.value]));
  return { date: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}:${part.second}` };
};

/** `now`, or 7:00 local time when it is between 21:00 and 7:00 (E7) */
export function afterNight(now: Date, timeZone: string): Date {
  const { date, time } = localParts(now, timeZone);
  if (time >= "07:00:00" && time < "21:00:00") return now;
  const seven = Date.parse(`${time < "07:00:00" ? date : addDays(date, 1)}T07:00:00Z`);
  // The zone's offset at 7:00 itself: the clocks may change during the night
  const offset = (at: number) => { const local = localParts(new Date(at), timeZone); return Date.parse(`${local.date}T${local.time}Z`) - at; };
  return new Date(seven - offset(seven - offset(seven)));
}

/** "Thursday, January 7, 5:00 PM to 6:00 PM (Central Time)" */
export function sessionTimeText(startsAt: Date, endsAt: Date, timeZone: string): string {
  const text = (at: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone, ...options }).format(at).replace(/\u202f/g, " ");
  const clock = { hour: "numeric", minute: "2-digit" } as const;
  const zone = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" }).formatToParts(startsAt).find((p) => p.type === "timeZoneName")!.value;
  return `${text(startsAt, { weekday: "long", month: "long", day: "numeric" })}, ${text(startsAt, clock)} to ${text(endsAt, clock)} (${zone})`;
}

/** "Thursday, January 7 at 9:00 AM Central Time" */
export const momentText = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", {
  timeZone, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "longGeneric",
}).format(at).replace(/\u202f/g, " ");

// Recipients

const athletesOf = (executor: Transaction | typeof db, organizationId: string, ids: string[]) => executor.select({
  id: users.id, name: users.fullName, emails: users.emails, parentEmail: users.parentEmail, birthDate: users.birthDate, birthYear: users.birthYear,
  isMinor: users.isMinor, coppaStatus: users.coppaStatus, deletedAt: users.deletedAt, coachSetGroup: sessionAthleteSettings.coachSetGroup,
}).from(users)
  .leftJoin(sessionAthleteSettings, and(eq(sessionAthleteSettings.organizationId, organizationId), eq(sessionAthleteSettings.athleteId, users.id)))
  .where(inArray(users.id, ids)).orderBy(users.id);
type Athlete = Awaited<ReturnType<typeof athletesOf>>[number];

/** Stricter than the booking rules: a birth year or the minor flag also wins over the group the coach set */
const isMinor = (athlete: Athlete, timeZone: string) => !isAdultOn(athlete, todayIn(timeZone))
  || (!athlete.birthDate && (athlete.isMinor || (athlete.birthYear !== null && !birthYearProvesAge(athlete.birthYear, 18))));

/** The addresses that can receive mail. Only a verified one gets any: that is checked when the email is sent. */
const deliverable = (emails: Array<string | null> | null) => (emails ?? []).map((e) => e?.trim() ?? "").filter((e) => !isPlaceholderEmail(e));

/** An adult; a minor and the parent (E2); or the parent only when the athlete is or may be under 13 (E5), consent was revoked, or both have the same address */
function familyAddresses(athlete: Athlete, timeZone: string): Array<{ to: Recipient; emails: string[] }> {
  const own = deliverable(athlete.emails);
  if (!isMinor(athlete, timeZone)) return own.length > 0 ? [{ to: "athlete", emails: own }] : [];
  const parent = deliverable([athlete.parentEmail]);
  const mayBeUnder13 = athlete.birthDate ? isUnder13OrUnknownDob(athlete.birthDate) : !birthYearProvesAge(athlete.birthYear, COPPA_AGE_THRESHOLD);
  const others = mayBeUnder13 || athlete.coppaStatus === "consent_revoked" ? [] : own.filter((email) => email.toLowerCase() !== parent[0]?.toLowerCase());
  return [{ to: "parent" as const, emails: parent }, { to: "athlete" as const, emails: others }].filter((r) => r.emails.length > 0);
}

/** E10: the athletes who get a coach's message, themselves or, for a minor, through the parent */
export async function reachableByMessage(tx: Transaction, organizationId: string, athleteIds: string[]): Promise<Set<string>> {
  const [settings] = await tx.select({ timeZone: sessionSettings.timeZone }).from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId));
  const reachable = new Set<string>();
  if (!settings?.timeZone) return reachable;
  for (const athlete of await athletesOf(tx, organizationId, athleteIds)) {
    const first = isMinor(athlete, settings.timeZone) ? "parent" : "athlete";
    const emails = familyAddresses(athlete, settings.timeZone).find((a) => a.to === first)?.emails;
    if (emails && await firstVerifiedAddress(emails, first === "parent" ? { parentOf: athlete.id, notByAthlete: true } : { userId: athlete.id }, tx)) reachable.add(athlete.id);
  }
  return reachable;
}

/** Who writes a message, and the address that gets the replies. Undefined when the account is closed or has no verified address. */
export async function messageSender(executor: Transaction | typeof db, id: string) {
  const [user] = await executor.select({ id: users.id, name: users.fullName, emails: users.emails, isSiteAdmin: users.isSiteAdmin }).from(users)
    .where(and(eq(users.id, id), isNull(users.deletedAt), eq(users.isActive, true)));
  const replyTo = user && await firstVerifiedAddress(deliverable(user.emails), { userId: id }, executor);
  return replyTo ? { ...user, replyTo } : undefined;
}

/** Coaches and org admins: either may be the one at the session */
export async function coachAddresses(executor: Transaction | typeof db, organizationId: string): Promise<Array<{ id: string; emails: string[] }>> {
  const coaches = await executor.select({ id: users.id, emails: users.emails }).from(userOrganizations).innerJoin(users, eq(users.id, userOrganizations.userId))
    .where(and(eq(userOrganizations.organizationId, organizationId), inArray(userOrganizations.role, ["coach", "org_admin"]), isNull(users.deletedAt), eq(users.isActive, true)));
  return coaches.map(({ id, emails }) => ({ id, emails: deliverable(emails) })).filter((c) => c.emails.length > 0);
}

// Queue

/** One email per recipient and athlete, for all of the athlete's bookings given. version: when the same bookings can change again. */
export async function queueFamilyEmails<B extends BookingRef>(
  tx: Transaction, kind: FamilyEmailKind, organizationId: string, bookings: B[],
  { isUrgent = () => false, earlier, note, senderId, version = "" }: { isUrgent?: (booking: B) => boolean; earlier?: Earlier; note?: string; senderId?: string; version?: string } = {},
): Promise<void> {
  if (bookings.length === 0) return;
  const [settings] = await tx.select({ timeZone: sessionSettings.timeZone }).from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId));
  const timeZone = settings?.timeZone;
  if (!timeZone) return;
  const now = new Date();
  const athletes = await athletesOf(tx, organizationId, [...new Set(bookings.map((b) => b.athleteId))]);
  const rows = athletes.flatMap((athlete) => {
    const own = bookings.filter((b) => b.athleteId === athlete.id).sort((a, b) => a.id.localeCompare(b.id));
    const urgent = own.some(isUrgent);
    return familyAddresses(athlete, timeZone).map(({ to, emails: [email] }) => ({
      organizationId, athleteId: athlete.id, sessionId: own.length === 1 ? own[0].sessionId : null, recipientEmail: email, kind,
      payload: { to, bookingIds: own.map((b) => b.id), urgent, earlier, note, senderId } satisfies Payload,
      sendAt: to === "athlete" && !urgent && isMinor(athlete, timeZone) ? afterNight(now, timeZone) : now,
      dedupeKey: [kind, own[0].id, version, to].join(":"),
      createdAt: now,
    }));
  });
  if (rows.length > 0) await tx.insert(sessionEmailOutbox).values(rows).onConflictDoNothing({ target: sessionEmailOutbox.dedupeKey });
}

/** R5: a family cancelled on the day of the session. Every cancellation counts; one that no longer stands is dropped when it is sent. */
export async function queueCoachEmails(tx: Transaction, organizationId: string, booking: BookingRef): Promise<void> {
  const now = new Date();
  const rows = (await coachAddresses(tx, organizationId)).map(({ id, emails: [email] }) => ({
    organizationId, athleteId: booking.athleteId, sessionId: booking.sessionId, recipientEmail: email, kind: "family_cancelled",
    payload: { to: "coach", bookingIds: [booking.id] } satisfies Payload, sendAt: now, dedupeKey: ["family_cancelled", booking.id, id].join(":"), createdAt: now,
  }));
  if (rows.length > 0) await tx.insert(sessionEmailOutbox).values(rows).onConflictDoNothing({ target: sessionEmailOutbox.dedupeKey });
}

/**
 * E9: at 9:00 the day before, in the zone of the session, or later that day until 21:00 when no server ran at 9:00. Not
 * for a booking made or a session changed since 9:00: the email about that is enough. An edit of the spots or the name
 * sends no email but counts as a change too.
 */
export async function queueReminderEmails(): Promise<void> {
  const local = sql`(${new Date().toISOString()}::timestamptz AT TIME ZONE ${trainingSessions.timeZone})`;
  const nine = sql`((${trainingSessions.sessionDate} - 1 + time '09:00') AT TIME ZONE ${trainingSessions.timeZone})`;
  const due = await db.select({
    id: sessionBookings.id, athleteId: sessionBookings.athleteId, sessionId: sessionBookings.sessionId, organizationId: sessionBookings.organizationId, sessionDate: trainingSessions.sessionDate,
  }).from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .innerJoin(organizations, eq(organizations.id, sessionBookings.organizationId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, sessionBookings.organizationId))
    .where(and(
      eq(sessionBookings.status, "active"), eq(trainingSessions.status, "published"), eq(organizations.isActive, true), eq(sessionSettings.sessionsEnabled, true),
      sql`${trainingSessions.sessionDate} = ${local}::date + 1`, sql`${local}::time >= '09:00' AND ${local}::time < '21:00'`,
      sql`${sessionBookings.bookedAt} < ${nine}`, sql`${trainingSessions.updatedAt} < ${nine}`,
      // Only saves work, every minute until 21:00: the dedupe key already stops a second one
      notExists(db.select({ one: sql`1` }).from(sessionEmailOutbox).where(and(
        eq(sessionEmailOutbox.athleteId, sessionBookings.athleteId),
        sql`starts_with(${sessionEmailOutbox.dedupeKey}, 'reminder:' || ${sessionBookings.id} || ':' || ${trainingSessions.sessionDate}::text || ':')`,
      ))),
    ))
    .orderBy(asc(trainingSessions.startsAt), asc(trainingSessions.id));
  // One session per call: an athlete with two sessions gets an email for each
  for (const sessionId of new Set(due.map((b) => b.sessionId))) {
    const bookings = due.filter((b) => b.sessionId === sessionId);
    try {
      await db.transaction((tx) => queueFamilyEmails(tx, "reminder", bookings[0].organizationId, bookings, { version: bookings[0].sessionDate }));
    } catch (error) {
      // Not the error itself: it can hold an address
      console.error(`Session reminder for session ${sessionId} failed:`, error instanceof Error ? error.name : "unknown error");
    }
  }
}

// Content

export const appUrl = () => (process.env.APP_URL || process.env.BASE_URL || "https://athletemetrics.app").replace(/\/$/, "");

/** Derived, not random: every try of an email has the same link, so no unsent ones stay valid and one that did arrive works */
async function cancelLink(bookingId: string, emailId: string): Promise<string> {
  const token = crypto.createHmac("sha256", process.env.SESSION_SECRET!).update(`session-cancel:${bookingId}:${emailId}`).digest("hex");
  await db.insert(sessionCancelTokens).values({ tokenHash: hashToken(token), bookingId, emailId }).onConflictDoNothing();
  return `${appUrl()}/cancel-booking?token=${token}`;
}

/** Null when it is no longer true */
async function makeContent(mail: OutboxRow, athlete: Athlete, organizationName: string, timeZone: string, waiverUrl: string | null, sessionsEnabled: boolean, senderName?: string): Promise<Pick<SessionEmailContent, "subject" | "lines"> | null> {
  const { to, bookingIds, earlier, note } = mail.payload as Payload;
  const now = new Date();
  const bookings = await db.select({ id: sessionBookings.id, status: sessionBookings.status, session: trainingSessions, area: sessionLocations.publicArea, address: sessionLocations.address, mapUrl: sessionLocations.mapUrl, program: trainingPrograms.name })
    .from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .innerJoin(sessionLocations, eq(sessionLocations.id, trainingSessions.locationId))
    .leftJoin(trainingPrograms, eq(trainingPrograms.id, trainingSessions.programId))
    .where(and(inArray(sessionBookings.id, bookingIds), eq(sessionBookings.athleteId, athlete.id)))
    .orderBy(asc(trainingSessions.startsAt), asc(trainingSessions.id));
  const timesDiffer = (s: typeof trainingSessions.$inferSelect) =>
    !!earlier?.startsAt && (earlier.startsAt !== s.startsAt.toISOString() || earlier.endsAt !== s.endsAt.toISOString());
  const bookedAgain = new Set((mail.kind !== "removed" && mail.kind !== "family_cancelled" ? [] : await db.select({ sessionId: sessionBookings.sessionId }).from(sessionBookings)
    .where(and(eq(sessionBookings.athleteId, athlete.id), eq(sessionBookings.status, "active")))).map((b) => b.sessionId));
  const items = bookings.filter(({ status, session: s, address, mapUrl }) => {
    const booked = status === "active" && s.status === "published";
    if (["booked", "enrolled", "times_changed"].includes(mail.kind)) return booked && s.startsAt > now;
    if (mail.kind === "repeat_changed" || mail.kind === "message") return booked && s.endsAt > now;
    if (mail.kind === "changed") return booked && s.endsAt > now && (timesDiffer(s) || earlier?.address !== address || earlier.mapUrl !== mapUrl);
    if (mail.kind === "reminder") return booked && s.sessionDate === addDays(localParts(now, s.timeZone).date, 1);
    return !bookedAgain.has(s.id);
  });
  if (items.length === 0) return null;

  const [{ id: bookingId, session, address, mapUrl, program }] = items;
  const when = (s: typeof session) => sessionTimeText(s.startsAt, s.endsAt, timeZone);
  const nameAndDate = `${session.name}, ${new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(session.startsAt)}`;
  const subject = (title: string) => `${title}: ${items.length === 1 ? nameAndDate : `${items.length} sessions`}`;
  const list = items.flatMap((i) => [i.session.name, when(i.session)]);
  const mapOf = (i: { mapUrl: string | null }) => (i.mapUrl ? [{ label: "Map", url: i.mapUrl }] : []);
  const placeOf = (i: (typeof items)[number]) => [...(i.address ? [i.address] : []), ...mapOf(i)];
  // One-time copies in the family's calendar: none for a date that started
  const ahead = items.filter((i) => i.session.startsAt > now);
  const linkEach = ahead.length <= MAX_CALENDAR_LINKS;
  const calendarOf = ({ session: s, area, address, mapUrl }: (typeof items)[number]) => (linkEach && s.startsAt > now ? [{
    label: items.length === 1 ? "Add to Google Calendar" : `Add ${when(s).split(" to ")[0]} to Google Calendar`,
    url: googleCalendarUrl(sessionCalendarEntry({ ...s, area, address, mapUrl })),
  }] : []);
  const allDates = linkEach ? [] : [{ label: "Add dates to your calendar", url: `${appUrl()}/my-sessions` }];
  const oldEntry = ahead.length > 0 ? ["If you added an earlier time or place to your calendar, delete the old entry."] : [];
  /** Every date with its place, and its own cancel and calendar link until it starts */
  const datesWithLinks = async () => {
    const named = !program && items.some((i) => i.session.name !== session.name); // a date of a repeat can have its own name
    const lines: SessionEmailContent["lines"] = items.some((i) => i.session.startsAt > now) ? ["Can't make a date? Cancel only that one with its link."] : [];
    for (const i of items) {
      lines.push([named && i.session.name, when(i.session), i.address].filter(Boolean).join(", "), ...mapOf(i));
      if (i.session.startsAt > now) lines.push({ label: `Cancel ${when(i.session).split(" to ")[0]}`, url: await cancelLink(i.id, mail.id) });
      lines.push(...calendarOf(i));
    }
    return [...lines, ...allDates];
  };
  const parent = to === "parent";
  const footer = `Sent for ${organizationName} by AthleteMetrics.`;

  const waiverLines = async (before = "training") => (waiverUrl && !(await waiversOnFile(db, mail.organizationId, [athlete])).has(athlete.id)
    ? [`Sign the waiver before ${before}:`, { label: "Sign the waiver", url: waiverUrl }] : []);

  // The page is gone while Sessions is off
  const otherSessions = sessionsEnabled ? [{ label: "See other sessions", url: `${appUrl()}/my-sessions/schedule` }] : [];

  switch (mail.kind) {
    case "repeat_changed": // M3: the dates of a repeat that moved or were published
      return {
        subject: subject("Changed"),
        lines: [
          `${parent ? "Your athlete's" : "Your"} dates of ${session.name} have changed. ${parent ? "Your athlete is" : "You are"} booked on the dates below, at the times and places shown.`,
          ...(await waiverLines()), ...(await datesWithLinks()), ...oldEntry, footer,
        ],
      };
    case "booked":
      if (items.length > 1) {
        return { subject: subject("Booked"), lines: [`${parent ? "Your athlete is" : "You are"} booked for ${session.name}:`, ...(await waiverLines()), ...(await datesWithLinks()), footer] };
      }
      return {
        subject: subject("Booked"),
        lines: [
          parent ? "Your athlete is booked:" : "You are booked:", ...list, ...placeOf(items[0]), ...calendarOf(items[0]),
          ...(await waiverLines()),
          "Can't make it?", { label: "Cancel here", url: await cancelLink(bookingId, mail.id) }, footer,
        ],
      };
    case "reminder":
      return {
        subject: subject("Reminder"),
        lines: [
          parent ? "Your athlete has a session tomorrow:" : "You have a session tomorrow:", ...list, ...placeOf(items[0]), ...calendarOf(items[0]),
          ...(await waiverLines("the session")), // it can be an evaluation
          "Can't make it?", { label: "Cancel here", url: await cancelLink(bookingId, mail.id) }, footer,
        ],
      };
    case "enrolled": // G6: every date with its own link
    case "times_changed": { // G8, G14: every date the athlete has now
      const enrolled = mail.kind === "enrolled";
      return {
        subject: `${enrolled ? "Enrolled" : "New dates"}: ${program}, ${items.length === 1 ? "1 session" : `${items.length} sessions`}`,
        lines: [
          enrolled ? `${parent ? "Your athlete is" : "You are"} enrolled in ${program}:`
            : `The weekly times of ${program} have changed. ${parent ? "Your athlete is" : "You are"} booked on the dates below. This list replaces the dates in earlier emails about the program.`,
          ...(await waiverLines()),
          ...(await datesWithLinks()), ...(enrolled ? [] : oldEntry), footer,
        ],
      };
    }
    case "changed": {
      const before = [
        timesDiffer(session) && sessionTimeText(new Date(earlier!.startsAt!), new Date(earlier!.endsAt!), timeZone), earlier!.address !== address && earlier!.address,
      ].filter(Boolean).join(", ");
      return {
        subject: subject("Changed"),
        lines: [
          `${parent ? "Your athlete's" : "Your"} ${items.length === 1 ? "session has" : "sessions have"} changed. Now:`,
          ...items.flatMap((i) => [i.session.name, when(i.session), ...placeOf(i), ...calendarOf(i)]),
          ...allDates,
          ...(before ? [`Before: ${before}`] : []),
          ...(earlier!.mapUrl && earlier!.mapUrl !== mapUrl ? [{ label: "Map before the change", url: earlier!.mapUrl }] : []),
          ...oldEntry, footer,
        ],
      };
    }
    case "cancelled":
      return { subject: subject("Cancelled"), lines: [items.length === 1 ? "This session is cancelled:" : "These sessions are cancelled:", ...list, ...(note ? [`From the coach: ${note}`] : []), ...otherSessions, footer] };
    case "removed":
      return { subject: subject("No longer booked"), lines: [parent ? "Your athlete is no longer booked:" : "You are no longer booked:", ...list, footer] };
    case "cancelled_by_link":
      return { subject: subject("Spot cancelled"), lines: [`${parent ? "Your athlete's" : "Your"} spot was cancelled with the link in the email:`, ...list, footer] };
    case "message": // E10
      return {
        subject: `Message about ${nameAndDate}`,
        lines: [
          `${senderName} sent a message to everyone booked on this session:`, ...list,
          to === "athlete" && isMinor(athlete, timeZone) ? "Do not reply to this email. To answer, ask a parent to reply to their copy." : `Reply to this email to answer ${senderName}.`,
          // Last and with a label, so the coach's words do not look like ours
          "From the coach:", ...note!.split(/\s*[\r\n]+\s*/), footer,
        ],
      };
    case "family_cancelled":
      return { subject: subject("Cancelled by family"), lines: [`${athlete.name} is not coming today. The family cancelled:`, ...list, footer] };
    default:
      throw new Error(`Unknown session email: ${mail.kind}`);
  }
}

// Send

/** The oldest email that is due, or whose server stopped while sending it; reminders after all others. SKIP LOCKED and the committed gave_up_at keep every other server away from it. */
const claim = () => db.transaction(async (tx): Promise<OutboxRow | undefined> => {
  const now = new Date();
  const [due] = await tx.select({ id: sessionEmailOutbox.id, attempts: sessionEmailOutbox.attempts }).from(sessionEmailOutbox)
    .where(and(lte(sessionEmailOutbox.sendAt, now), isNull(sessionEmailOutbox.sentAt), or(
      isNull(sessionEmailOutbox.gaveUpAt),
      and(eq(sessionEmailOutbox.lastError, INTERRUPTED), lte(sessionEmailOutbox.gaveUpAt, new Date(now.getTime() - TAKE_OVER_AFTER))),
    )))
    .orderBy(sql`${sessionEmailOutbox.kind} = 'reminder'`, asc(sessionEmailOutbox.sendAt), asc(sessionEmailOutbox.createdAt)).limit(1).for("update", { skipLocked: true });
  if (!due) return undefined;
  // Counted now, so an email that stops the server every time is given up too
  const [claimed] = await tx.update(sessionEmailOutbox).set({ gaveUpAt: now, lastError: INTERRUPTED, attempts: due.attempts + 1 }).where(eq(sessionEmailOutbox.id, due.id)).returning();
  return claimed;
});

/** E10: "wait" while the parent's copy of the same message may still go out, "never" when it was given up, dropped or deleted */
async function afterParentCopy(mail: OutboxRow): Promise<"send" | "wait" | "never"> {
  const [copy] = await db.select({ sentAt: sessionEmailOutbox.sentAt, gaveUpAt: sessionEmailOutbox.gaveUpAt, lastError: sessionEmailOutbox.lastError })
    .from(sessionEmailOutbox).where(eq(sessionEmailOutbox.dedupeKey, mail.dedupeKey.replace(/:athlete$/, ":parent")));
  if (copy?.sentAt) return "send";
  return copy && (!copy.gaveUpAt || copy.lastError === INTERRUPTED) ? "wait" : "never";
}

/** What becomes of a claimed email. Null deletes the row. */
async function deliver(mail: OutboxRow): Promise<Partial<OutboxRow> | null> {
  const { to, urgent, senderId } = mail.payload as Payload;
  const dropped = (lastError: string) => ({ lastError });
  // An earlier try may have arrived. created_at is before the first try, so its key is still known for an hour.
  if (mail.attempts > MAX_ATTEMPTS || (mail.attempts > 1 && Date.now() - mail.createdAt.getTime() > 23 * HOUR)) return dropped("Too late to try again");
  const [athlete] = await athletesOf(db, mail.organizationId, [mail.athleteId]);
  if (!athlete || athlete.deletedAt) return null;
  const [organization] = await db.select({
    name: organizations.name, isActive: organizations.isActive, sessionsEnabled: sessionSettings.sessionsEnabled, waiverUrl: sessionSettings.waiverUrl,
    settingsZone: sessionSettings.timeZone, sessionZone: trainingSessions.timeZone,
  })
    .from(organizations).innerJoin(sessionSettings, eq(sessionSettings.organizationId, organizations.id)).leftJoin(trainingSessions, eq(trainingSessions.id, mail.sessionId ?? ""))
    .where(eq(organizations.id, mail.organizationId));
  // Nobody should travel to a cancelled session, so that email still goes out; the zone may be cleared when Sessions is off
  const timeZone = organization?.settingsZone ?? organization?.sessionZone;
  if (!timeZone || !organization.isActive || !(organization.sessionsEnabled || mail.kind === "cancelled")) return dropped("Sessions is off");
  const { name, waiverUrl } = organization;

  // The address may have been corrected, the athlete may have turned 18, the coach may have left
  const coach = to === "coach" ? (await coachAddresses(db, mail.organizationId)).find((c) => c.emails.includes(mail.recipientEmail)) : undefined;
  const emails = to === "coach" ? coach?.emails : familyAddresses(athlete, timeZone).find((a) => a.to === to)?.emails;
  if (!emails) return dropped("Not an address for this athlete any more");
  // Also a second try, or one that a stopped server left until the night
  const minorsCopy = to === "athlete" && isMinor(athlete, timeZone);
  const heldUntil = (sendAt: Date) => ({ attempts: mail.attempts - 1, sendAt, gaveUpAt: null, lastError: null });
  const sendAt = minorsCopy && !urgent ? afterNight(new Date(), timeZone) : new Date();
  if (sendAt > new Date()) return heldUntil(sendAt);

  const isMessage = mail.kind === "message";
  const sender = isMessage ? await messageSender(db, senderId!) : undefined;
  if (isMessage && !(sender && await hasOrgRole(sender, mail.organizationId, "coach"))) return dropped("Not from a coach any more");
  if (isMessage && minorsCopy) {
    const next = await afterParentCopy(mail);
    if (next === "wait") return heldUntil(new Date(Date.now() + 60_000));
    if (next === "never") return dropped("The parent did not get it");
  }

  const email = await firstVerifiedAddress(emails, to === "parent" ? { parentOf: athlete.id, notByAthlete: isMessage } : { userId: coach?.id ?? athlete.id });
  if (!email) return dropped("No verified address");
  // Stored before the cancel link is made: the link works only while this address is on file
  if (email !== mail.recipientEmail) await db.update(sessionEmailOutbox).set({ recipientEmail: email }).where(eq(sessionEmailOutbox.id, mail.id));

  const content = await makeContent(mail, athlete, name, timeZone, waiverUrl, organization.sessionsEnabled, sender?.name);
  if (!content) return dropped("No longer true");
  if (await emailService.sendSessionEmail(email, { ...content, organizationName: name, replyTo: minorsCopy ? undefined : sender?.replyTo }, mail.id)) return { sentAt: new Date(), gaveUpAt: null, lastError: null };
  return retry(mail);
}

/** After 1, 4, 16, 64 and 256 minutes */
function retry(mail: OutboxRow): Partial<OutboxRow> {
  if (mail.attempts >= MAX_ATTEMPTS) return { lastError: "Not accepted" };
  return { sendAt: new Date(Date.now() + 4 ** (mail.attempts - 1) * 60_000), gaveUpAt: null, lastError: "Not accepted" };
}

/** Sends, holds or drops one email that is due. False when there is none. */
export async function sendNextSessionEmail(): Promise<boolean> {
  const mail = await claim();
  if (!mail) return false;
  let result: Partial<OutboxRow> | null;
  try {
    result = await deliver(mail);
  } catch (error) {
    // Not the error itself: it can hold an address
    console.error(`Session email ${mail.id} failed:`, error instanceof Error ? error.name : "unknown error");
    result = retry(mail);
  }
  // Only while it is still ours: another server may have taken over
  const row = and(eq(sessionEmailOutbox.id, mail.id), eq(sessionEmailOutbox.gaveUpAt, mail.gaveUpAt!));
  if (result) await db.update(sessionEmailOutbox).set(result).where(row);
  else await db.delete(sessionEmailOutbox).where(row);
  return true;
}
