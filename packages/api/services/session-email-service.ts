/**
 * Session emails (AM-FEAT-038, requirements E1-E7, E9, E10, M1, M7, R5).
 *
 * A change queues its emails in its own transaction (queueFamilyEmails, queueCoachEmails); the job queues the day-before
 * reminders (queueReminderEmails) and the question on Sunday who is coming that week (queueWeeklyEmails). A row holds only ids and what cannot be read later (the earlier time and place, the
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
import { currentReply } from "@shared/session-bookings";
import { addDays, mondayOf } from "@shared/training-sessions";
import { hashToken } from "../lib/token-hash";
import { hasOrgRole } from "../permissions/measurement-helpers";
import { emailService, type SessionEmailContent } from "./email-service";
import { waiversOnFile } from "./session-athlete-service";
import { currentReplySql, type Transaction } from "./session-changes";
import { firstVerifiedAddress } from "./verified-address";

type FamilyEmailKind = "booked" | "enrolled" | "times_changed" | "changed" | "repeat_changed" | "cancelled" | "removed" | "cancelled_by_link" | "reminder" | "weekly" | "message";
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
  /** The week a weekly email asks about */
  monday?: string;
  /** The dates that a weekly email had when it was sent: its link opens these only */
  sentBookingIds?: string[];
  /** The start of the session a No was for */
  startsAt?: string;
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
  const coaches = await executor.selectDistinct({ id: users.id, emails: users.emails }).from(userOrganizations).innerJoin(users, eq(users.id, userOrganizations.userId))
    .where(and(eq(userOrganizations.organizationId, organizationId), inArray(userOrganizations.role, ["coach", "org_admin"]), isNull(users.deletedAt), eq(users.isActive, true)));
  return coaches.map(({ id, emails }) => ({ id, emails: deliverable(emails) })).filter((c) => c.emails.length > 0);
}

// Queue

const sameAddress = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The address that an email to this recipient goes to now, or undefined when none is verified */
async function currentAddress(organizationId: string, athleteId: string, to: Recipient, timeZone: string): Promise<string | undefined> {
  const [athlete] = await athletesOf(db, organizationId, [athleteId]);
  const emails = athlete && familyAddresses(athlete, timeZone).find((a) => a.to === to)?.emails;
  return emails && firstVerifiedAddress(emails, to === "parent" ? { parentOf: athleteId } : { userId: athleteId });
}

/**
 * Whether an email with this token still reaches who it was sent to: the address is still that of the athlete, or of the
 * parent, as it was then, and still verified. A corrected address: whoever has the old mailbox must not keep the link.
 */
export async function stillReaches(mail: Pick<OutboxRow, "organizationId" | "athleteId" | "recipientEmail" | "payload">, timeZone: string): Promise<boolean> {
  const [athlete] = await athletesOf(db, mail.organizationId, [mail.athleteId]);
  if (!athlete || athlete.deletedAt) return false;
  const { to } = mail.payload as Payload;
  const email = familyAddresses(athlete, timeZone).find((a) => a.to === to)?.emails.find((e) => sameAddress(e, mail.recipientEmail));
  return !!email && !!(await firstVerifiedAddress([email], to === "parent" ? { parentOf: athlete.id } : { userId: athlete.id }));
}

/**
 * One email per recipient and athlete, for all of the athlete's bookings given. version: when the same bookings can change
 * again. skip: a booking that this recipient gets no email about. monday: of a weekly email, which is one per week.
 */
export async function queueFamilyEmails<B extends BookingRef>(
  tx: Transaction, kind: FamilyEmailKind, organizationId: string, bookings: B[],
  { isUrgent = () => false, earlier, note, senderId, version = "", monday, skip = () => false }: {
    isUrgent?: (booking: B) => boolean; earlier?: Earlier; note?: string; senderId?: string; version?: string; monday?: string; skip?: (booking: B, to: Recipient) => boolean;
  } = {},
): Promise<void> {
  if (bookings.length === 0) return;
  const [settings] = await tx.select({ timeZone: sessionSettings.timeZone }).from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId));
  const timeZone = settings?.timeZone;
  if (!timeZone) return;
  const now = new Date();
  const athletes = await athletesOf(tx, organizationId, [...new Set(bookings.map((b) => b.athleteId))]);
  const rows = athletes.flatMap((athlete) => {
    const all = bookings.filter((b) => b.athleteId === athlete.id).sort((a, b) => a.id.localeCompare(b.id));
    const urgent = all.some(isUrgent);
    return familyAddresses(athlete, timeZone).map(({ to, emails: [email] }) => ({ to, email, own: all.filter((b) => !skip(b, to)) })).filter(({ own }) => own.length > 0).map(({ to, email, own }) => ({
      organizationId, athleteId: athlete.id, sessionId: own.length === 1 ? own[0].sessionId : null, recipientEmail: email, kind,
      payload: { to, bookingIds: own.map((b) => b.id), urgent, earlier, note, senderId, monday } satisfies Payload,
      sendAt: to === "athlete" && !urgent && isMinor(athlete, timeZone) ? afterNight(now, timeZone) : now,
      dedupeKey: (monday ? [kind, organizationId, athlete.id, monday, to] : [kind, own[0].id, version, to]).join(":"),
      createdAt: now,
    }));
  });
  if (rows.length > 0) await tx.insert(sessionEmailOutbox).values(rows).onConflictDoNothing({ target: sessionEmailOutbox.dedupeKey });
}

/**
 * R5: on the day of the session a family cancelled, or answered No for a program date. Every cancellation counts; a No is
 * told once per start time (startsAt). One that no longer stands is dropped when it is sent, and queued again by a later No:
 * also while the job is dropping it, because clearing gave_up_at takes the row from the job.
 */
export async function queueCoachEmails(tx: Transaction, organizationId: string, booking: BookingRef, kind: "family_cancelled" | "said_no" = "family_cancelled", startsAt?: string): Promise<void> {
  const now = new Date();
  const rows = (await coachAddresses(tx, organizationId)).map(({ id, emails: [email] }) => ({
    organizationId, athleteId: booking.athleteId, sessionId: booking.sessionId, recipientEmail: email, kind,
    payload: { to: "coach", bookingIds: [booking.id], startsAt } satisfies Payload, sendAt: now, dedupeKey: [kind, booking.id, ...(startsAt ? [startsAt] : []), id].join(":"), createdAt: now,
  }));
  if (rows.length > 0) await tx.insert(sessionEmailOutbox).values(rows).onConflictDoUpdate({
    target: sessionEmailOutbox.dedupeKey, set: { sendAt: now, gaveUpAt: null, lastError: null, attempts: 0, createdAt: now }, setWhere: isNull(sessionEmailOutbox.sentAt),
  });
}

/** The wall clock now in the zone of the session */
const localNow = () => sql`(${new Date().toISOString()}::timestamptz AT TIME ZONE ${trainingSessions.timeZone})`;
const weeklyEnabled = () => process.env.SESSION_WEEKLY_EMAIL_ENABLED === "true";
/** Not sent and not given up; a row that is being sent has gave_up_at set too */
const isPending = (mail: Pick<OutboxRow, "sentAt" | "gaveUpAt" | "lastError">) => !mail.sentAt && (!mail.gaveUpAt || mail.lastError === INTERRUPTED);

/**
 * On Sunday from 16:00 to 21:00, in the zone of the session: one email per athlete and recipient that asks about every date
 * of the coming week without an answer. Only while SESSION_WEEKLY_EMAIL_ENABLED is "true".
 */
export async function queueWeeklyEmails(): Promise<void> {
  if (!weeklyEnabled()) return;
  const local = localNow();
  const unanswered = await db.select({
    id: sessionBookings.id, athleteId: sessionBookings.athleteId, sessionId: sessionBookings.sessionId, organizationId: sessionBookings.organizationId,
    monday: sql<string>`(${local}::date + 1)::text`,
  }).from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .innerJoin(organizations, eq(organizations.id, sessionBookings.organizationId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, sessionBookings.organizationId))
    .where(and(
      eq(sessionBookings.status, "active"), eq(trainingSessions.status, "published"), eq(organizations.isActive, true), eq(sessionSettings.sessionsEnabled, true),
      sql`extract(isodow FROM ${local}) = 7`, sql`${local}::time >= '16:00' AND ${local}::time < '21:00'`,
      sql`${trainingSessions.sessionDate} BETWEEN ${local}::date + 1 AND ${local}::date + 7`,
      sql`${currentReplySql} IS NULL`,
      // Only saves work, like the one of the reminder
      notExists(db.select({ one: sql`1` }).from(sessionEmailOutbox).where(and(
        eq(sessionEmailOutbox.athleteId, sessionBookings.athleteId),
        sql`starts_with(${sessionEmailOutbox.dedupeKey}, 'weekly:' || ${sessionBookings.organizationId} || ':' || ${sessionBookings.athleteId} || ':' || (${local}::date + 1)::text || ':')`,
      ))),
    ))
    .orderBy(asc(sessionBookings.organizationId), asc(trainingSessions.startsAt));
  for (const key of new Set(unanswered.map((b) => `${b.organizationId}:${b.monday}`))) {
    const bookings = unanswered.filter((b) => `${b.organizationId}:${b.monday}` === key);
    const { organizationId, monday } = bookings[0];
    try {
      await db.transaction((tx) => queueFamilyEmails(tx, "weekly", organizationId, bookings, { monday }));
    } catch (error) {
      // Not the error itself: it can hold an address
      console.error(`Weekly session email for organization ${organizationId} failed:`, error instanceof Error ? error.name : "unknown error");
    }
  }
}

/**
 * E9: at 9:00 the day before, in the zone of the session, or later that day until 21:00 when no server ran at 9:00. Not
 * for a booking made or a session changed since 9:00: the email about that is enough. An edit of the spots or the name
 * sends no email but counts as a change too. Not after a No.
 * A program date on Monday: the weekly email asks on Sunday at 16:00 and has the place and the waiver link too. So without
 * an answer the reminder waits for it, until 19:00. Whoever got the date in that email gets no reminder, answered or not.
 */
export async function queueReminderEmails(): Promise<void> {
  const local = localNow();
  // Sunday, because only tomorrow's sessions are read
  const monday = sql`(${trainingSessions.programId} IS NOT NULL AND extract(isodow FROM ${trainingSessions.sessionDate}) = 1)`;
  const byWeekly = weeklyEnabled() ? monday : sql`false`;
  const nine = sql`((${trainingSessions.sessionDate} - 1 + time '09:00') AT TIME ZONE ${trainingSessions.timeZone})`;
  const due = await db.select({
    id: sessionBookings.id, athleteId: sessionBookings.athleteId, sessionId: sessionBookings.sessionId, organizationId: sessionBookings.organizationId, sessionDate: trainingSessions.sessionDate,
    monday: sql<boolean>`${monday}`, waits: sql<boolean>`${byWeekly} AND ${currentReplySql} IS NULL AND ${local}::time < '19:00'`, timeZone: sessionSettings.timeZone,
  }).from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .innerJoin(organizations, eq(organizations.id, sessionBookings.organizationId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, sessionBookings.organizationId))
    .where(and(
      eq(sessionBookings.status, "active"), eq(trainingSessions.status, "published"), eq(organizations.isActive, true), eq(sessionSettings.sessionsEnabled, true),
      sql`${trainingSessions.sessionDate} = ${local}::date + 1`, sql`${local}::time >= '09:00' AND ${local}::time < '21:00'`,
      sql`${sessionBookings.bookedAt} < ${nine}`, sql`${trainingSessions.updatedAt} < ${nine}`,
      sql`${currentReplySql} IS DISTINCT FROM 'no'`,
      sql`NOT (${byWeekly} AND ${currentReplySql} IS NULL AND ${local}::time < '16:00')`,
      // Only saves work, every minute until 21:00: the dedupe key already stops a second one. Not on such a Monday, when one recipient can get it and the other not yet.
      or(byWeekly, notExists(db.select({ one: sql`1` }).from(sessionEmailOutbox).where(and(
        eq(sessionEmailOutbox.athleteId, sessionBookings.athleteId),
        sql`starts_with(${sessionEmailOutbox.dedupeKey}, 'reminder:' || ${sessionBookings.id} || ':' || ${trainingSessions.sessionDate}::text || ':')`,
      )))),
    ))
    .orderBy(asc(trainingSessions.startsAt), asc(trainingSessions.id));
  // One session per call: an athlete with two sessions gets an email for each
  for (const sessionId of new Set(due.map((b) => b.sessionId))) {
    const bookings = due.filter((b) => b.sessionId === sessionId);
    const { organizationId, sessionDate } = bookings[0];
    try {
      const weekly = !bookings[0].monday ? [] : await db.select().from(sessionEmailOutbox).where(and(
        eq(sessionEmailOutbox.organizationId, organizationId), eq(sessionEmailOutbox.kind, "weekly"), inArray(sessionEmailOutbox.athleteId, bookings.map((b) => b.athleteId)),
        sql`${sessionEmailOutbox.payload}->>'monday' = ${sessionDate}`,
      ));
      const skipped = new Set<string>();
      for (const mail of weekly) {
        const { to, bookingIds, sentBookingIds } = mail.payload as Payload;
        const booking = bookings.find((b) => b.athleteId === mail.athleteId && (mail.sentAt ? sentBookingIds : bookingIds)?.includes(b.id));
        if (!booking) continue;
        const address = mail.sentAt && await currentAddress(organizationId, mail.athleteId, to, booking.timeZone!);
        // Sent to an address that was corrected since: the new one gets the reminder, as soon as it is verified
        if (mail.sentAt ? !address || sameAddress(address, mail.recipientEmail) : booking.waits && isPending(mail)) skipped.add(`${booking.id}:${to}`);
      }
      await db.transaction((tx) => queueFamilyEmails(tx, "reminder", organizationId, bookings, { version: sessionDate, skip: (b, to) => skipped.has(`${b.id}:${to}`) }));
    } catch (error) {
      // Not the error itself: it can hold an address
      console.error(`Session reminder for session ${sessionId} failed:`, error instanceof Error ? error.name : "unknown error");
    }
  }
}

// Content

export const appUrl = () => (process.env.APP_URL || process.env.BASE_URL || "https://athletemetrics.app").replace(/\/$/, "");

/** Derived, not random: every try of an email has the same link, so no unsent ones stay valid and one that did arrive works */
async function tokenLink(path: "/cancel-booking" | "/session-reply", bookingId: string, emailId: string): Promise<string> {
  const token = crypto.createHmac("sha256", process.env.SESSION_SECRET!).update(`session-cancel:${bookingId}:${emailId}`).digest("hex");
  await db.insert(sessionCancelTokens).values({ tokenHash: hashToken(token), bookingId, emailId }).onConflictDoNothing();
  return `${appUrl()}${path}?token=${token}`;
}

/** Null when it is no longer true */
async function makeContent(mail: OutboxRow, athlete: Athlete, organizationName: string, timeZone: string, waiverUrl: string | null, sessionsEnabled: boolean, senderName?: string): Promise<Pick<SessionEmailContent, "subject" | "lines"> | null> {
  const { to, bookingIds, earlier, note, monday, sentBookingIds = [], startsAt } = mail.payload as Payload;
  const now = new Date();
  const bookings = await db.select({ id: sessionBookings.id, status: sessionBookings.status, reply: sessionBookings.reply, replyStartsAt: sessionBookings.replyStartsAt, session: trainingSessions, area: sessionLocations.publicArea, address: sessionLocations.address, mapUrl: sessionLocations.mapUrl, program: trainingPrograms.name })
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
  const parent = to === "parent";
  const answerOf = (b: (typeof bookings)[number]) => currentReply(b, b.session.startsAt);
  const items = bookings.filter((b) => {
    const { status, session: s, address, mapUrl } = b;
    const booked = status === "active" && s.status === "published";
    if (mail.kind === "weekly") return booked && s.startsAt > now && !answerOf(b) && mondayOf(s.sessionDate) === monday;
    if (mail.kind === "said_no") return booked && answerOf(b) === "no" && s.startsAt.toISOString() === startsAt && s.sessionDate === localParts(now, s.timeZone).date;
    if (["booked", "enrolled", "times_changed"].includes(mail.kind)) return booked && s.startsAt > now;
    if (mail.kind === "repeat_changed" || mail.kind === "message") return booked && s.endsAt > now;
    if (mail.kind === "changed") return booked && s.endsAt > now && (timesDiffer(s) || earlier?.address !== address || earlier.mapUrl !== mapUrl);
    if (mail.kind === "reminder") return booked && answerOf(b) !== "no" && s.sessionDate === addDays(localParts(now, s.timeZone).date, 1);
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
  /** A page that asks "is the athlete coming?" for one date */
  const answerLink = async (item: (typeof items)[number], after = "") => ({
    label: `${answerOf(item) ? "Change your answer" : "Answer"}${after}`, url: await tokenLink("/session-reply", item.id, mail.id),
  });
  /** Under an email about one date: a program date, or a reminder that nobody answered, is answered; any other spot can be cancelled */
  const replyLines = async (): Promise<SessionEmailContent["lines"]> => (session.programId || (mail.kind === "reminder" && !answerOf(items[0]))
    ? [answerOf(items[0]) === "yes" ? "You answered: Yes, coming." : parent ? "Is your athlete coming?" : "Are you coming?", await answerLink(items[0])]
    : ["Can't make it?", { label: "Cancel here", url: await tokenLink("/cancel-booking", bookingId, mail.id) }]);
  /** Every date with its place, and its own answer or cancel link and calendar link until it starts */
  const datesWithLinks = async () => {
    const named = !program && items.some((i) => i.session.name !== session.name); // a date of a repeat can have its own name
    const lines: SessionEmailContent["lines"] = [
      ...(ahead.some((i) => i.session.programId) ? [`Tell us for each date if ${parent ? "your athlete is" : "you are"} coming. You can change the answer until the session starts.`] : []),
      ...(ahead.some((i) => !i.session.programId) ? ["Can't make a date? Cancel only that one with its link."] : []),
    ];
    for (const i of items) {
      lines.push([named && i.session.name, when(i.session), i.address].filter(Boolean).join(", "), ...mapOf(i));
      const date = when(i.session).split(" to ")[0];
      if (i.session.startsAt > now) lines.push(i.session.programId ? await answerLink(i, ` for ${date}`) : { label: `Cancel ${date}`, url: await tokenLink("/cancel-booking", i.id, mail.id) });
      lines.push(...calendarOf(i));
    }
    return [...lines, ...allDates];
  };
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
          `${parent ? "Your athlete's" : "Your"} dates of ${session.name} have changed. ${parent ? "Your athlete is" : "You are"} signed up for the dates below, at the times and places shown.`,
          ...(await waiverLines()), ...(await datesWithLinks()), ...oldEntry, footer,
        ],
      };
    case "booked":
      if (items.length > 1) {
        return { subject: subject("Signed up"), lines: [`${parent ? "Your athlete is" : "You are"} signed up for ${session.name}:`, ...(await waiverLines()), ...(await datesWithLinks()), footer] };
      }
      return {
        subject: subject("Signed up"),
        lines: [
          parent ? "Your athlete is signed up:" : "You are signed up:", ...list, ...placeOf(items[0]), ...calendarOf(items[0]),
          ...(await waiverLines()), ...(await replyLines()), footer,
        ],
      };
    case "reminder":
      return {
        subject: subject("Reminder"),
        lines: [
          parent ? "Your athlete has a session tomorrow:" : "You have a session tomorrow:", ...list, ...placeOf(items[0]), ...calendarOf(items[0]),
          ...(await waiverLines("the session")), // it can be an evaluation
          ...(await replyLines()), footer,
        ],
      };
    case "weekly":
      // Before it is sent, so the link works at once. Added to those of an earlier try, which may have arrived.
      await db.update(sessionEmailOutbox).set({ payload: { ...(mail.payload as Payload), sentBookingIds: [...new Set([...sentBookingIds, ...items.map((i) => i.id)])] } }).where(eq(sessionEmailOutbox.id, mail.id));
      return {
        subject: subject("Please answer"),
        lines: [
          parent ? "Is your athlete coming? Please answer for the coming week:" : "Are you coming? Please answer for the coming week:", ...items.flatMap((i) => [i.session.name, when(i.session), ...placeOf(i)]),
          ...(await waiverLines("the first session")),
          { label: "Answer for this week", url: await tokenLink("/session-reply", bookingId, mail.id) },
          "You can change the answer until the session starts.", footer,
        ],
      };
    case "enrolled": // G6: every date with its own link
    case "times_changed": { // G8, G14: every date the athlete has now
      const enrolled = mail.kind === "enrolled";
      return {
        subject: `${enrolled ? "Enrolled" : "New dates"}: ${program}, ${items.length === 1 ? "1 session" : `${items.length} sessions`}`,
        lines: [
          enrolled ? `${parent ? "Your athlete is" : "You are"} enrolled in ${program}:`
            : `The weekly times of ${program} have changed. ${parent ? "Your athlete is" : "You are"} signed up for the dates below. This list replaces the dates in earlier emails about the program.`,
          ...(await waiverLines()),
          ...(await datesWithLinks()), ...(enrolled ? [] : oldEntry), footer,
        ],
      };
    }
    case "changed": {
      const before = [
        timesDiffer(session) && sessionTimeText(new Date(earlier!.startsAt!), new Date(earlier!.endsAt!), timeZone), earlier!.address !== address && earlier!.address,
      ].filter(Boolean).join(", ");
      // An answer was for the earlier time
      const answers = await Promise.all(ahead.map((i) => answerLink(i, items.length === 1 ? "" : ` for ${when(i.session).split(" to ")[0]}`)));
      return {
        subject: subject("Changed"),
        lines: [
          `${parent ? "Your athlete's" : "Your"} ${items.length === 1 ? "session has" : "sessions have"} changed. Now:`,
          ...items.flatMap((i) => [i.session.name, when(i.session), ...placeOf(i), ...calendarOf(i)]),
          ...allDates,
          ...(before ? [`Before: ${before}`] : []),
          ...(earlier!.mapUrl && earlier!.mapUrl !== mapUrl ? [{ label: "Map before the change", url: earlier!.mapUrl }] : []),
          ...oldEntry, ...(ahead.some((i) => !answerOf(i)) ? [parent ? "Is your athlete coming?" : "Are you coming?"] : []), ...answers, footer,
        ],
      };
    }
    case "cancelled":
      return { subject: subject("Cancelled"), lines: [items.length === 1 ? "This session is cancelled:" : "These sessions are cancelled:", ...list, ...(note ? [`From the coach: ${note}`] : []), ...otherSessions, footer] };
    case "removed":
      return { subject: subject("No longer signed up"), lines: [parent ? "Your athlete is no longer signed up:" : "You are no longer signed up:", ...list, footer] };
    case "cancelled_by_link":
      return { subject: subject("Spot cancelled"), lines: [`${parent ? "Your athlete's" : "Your"} spot was cancelled with the link in the email:`, ...list, footer] };
    case "message": // E10
      return {
        subject: `Message about ${nameAndDate}`,
        lines: [
          `${senderName} sent a message to everyone signed up for this session:`, ...list,
          to === "athlete" && isMinor(athlete, timeZone) ? "Do not reply to this email. To answer, ask a parent to reply to their copy." : `Reply to this email to answer ${senderName}.`,
          // Last and with a label, so the coach's words do not look like ours
          "From the coach:", ...note!.split(/\s*[\r\n]+\s*/), footer,
        ],
      };
    case "family_cancelled":
      return { subject: subject("Cancelled by family"), lines: [`${athlete.name} is not coming today. The family cancelled:`, ...list, footer] };
    case "said_no":
      return {
        subject: subject("Not coming today"),
        lines: [`${athlete.name} is not coming today. The family answered No:`, ...list, "The family can still change this. See the roster for the current answer.", { label: "Open the roster", url: `${appUrl()}/sessions/${session.id}` }, footer],
      };
    default:
      throw new Error(`Unknown session email: ${mail.kind}`);
  }
}

// Send

/** The oldest email that is due, or whose server stopped while sending it; reminders after all others, and the many weekly ones last. SKIP LOCKED and the committed gave_up_at keep every other server away from it. */
const claim = () => db.transaction(async (tx): Promise<OutboxRow | undefined> => {
  const now = new Date();
  const [due] = await tx.select({ id: sessionEmailOutbox.id, attempts: sessionEmailOutbox.attempts }).from(sessionEmailOutbox)
    .where(and(lte(sessionEmailOutbox.sendAt, now), isNull(sessionEmailOutbox.sentAt), or(
      isNull(sessionEmailOutbox.gaveUpAt),
      and(eq(sessionEmailOutbox.lastError, INTERRUPTED), lte(sessionEmailOutbox.gaveUpAt, new Date(now.getTime() - TAKE_OVER_AFTER))),
    )))
    .orderBy(sql`CASE ${sessionEmailOutbox.kind} WHEN 'weekly' THEN 2 WHEN 'reminder' THEN 1 ELSE 0 END`, asc(sessionEmailOutbox.sendAt), asc(sessionEmailOutbox.createdAt)).limit(1).for("update", { skipLocked: true });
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
  return copy && isPending(copy) ? "wait" : "never";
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
  if (mail.kind === "weekly" && !weeklyEnabled()) return dropped("The weekly email is off");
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
