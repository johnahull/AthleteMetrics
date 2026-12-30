/**
 * Coach sessions and saved locations (AM-FEAT-038, requirements S1-S9 and M1-M12).
 *
 * The caller's access is checked by the routes. Every change locks the session row, so it cannot cross a booking, and
 * writes session_history in the same transaction. Postgres derives the instants (starts_at, ends_at) from the local
 * date and times. The emails to booked families are queued in the same transaction (session-email-service.ts).
 */

import { and, asc, eq, gt, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "../db";
import { sessionBookings, sessionLocations, sessionSettings, trainingSessions } from "@shared/schema";
import {
  addDays, mondayOf, type CoachSessionView, type CoachSessionWeek, type SessionCreateInput, type SessionLocationInput, type SessionLocationView,
  type SessionUpdateInput,
} from "@shared/training-sessions";
import { checkInOpensAt, type BookingReply } from "@shared/session-bookings";
import { waiversOnFile } from "./session-athlete-service";
import { activeBookings, endBookings, losesLevel } from "./session-booking-service";
import { currentReplySql, dateText, holdsPlace, lockSession, notFound, record, sessionCancelled, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { declineRequests, hasWaitingRequests, requestsHeldAt, sendDeclinedEmails, sendPlaceChangedEmails, type DeclinedRequests } from "./evaluation-request-service";
import { queueFamilyEmails, startsWithin12Hours } from "./session-email-service";

/** Lists, like the levels, are the same in any order */
export const sameValue = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b) ? [...a].sort().join() === [...b].sort().join() : a === b;

/** The fields of `next` that differ from `before`, with both values */
export function changes<T extends Record<string, unknown>>(before: Record<string, unknown>, next: T) {
  const keys = Object.keys(next).filter((key) => !sameValue(next[key], before[key]));
  return {
    earlierValues: Object.fromEntries(keys.map((key) => [key, before[key]])),
    newValues: Object.fromEntries(keys.map((key) => [key, next[key]])),
  };
}

// Locations

export const locationView = (row: typeof sessionLocations.$inferSelect): SessionLocationView =>
  ({ id: row.id, publicArea: row.publicArea, address: row.address, mapUrl: row.mapUrl, retired: row.retiredAt !== null });

/** The organization a location belongs to */
export async function locationOrganizationId(id: string): Promise<string | undefined> {
  return (await db.select({ organizationId: sessionLocations.organizationId }).from(sessionLocations).where(eq(sessionLocations.id, id)))[0]?.organizationId;
}

/** The locations a new session can use; retired ones are left out */
export async function listLocations(organizationId: string): Promise<SessionLocationView[]> {
  const rows = await db.select().from(sessionLocations)
    .where(and(eq(sessionLocations.organizationId, organizationId), isNull(sessionLocations.retiredAt)))
    .orderBy(asc(sessionLocations.publicArea), asc(sessionLocations.address));
  return rows.map(locationView);
}

export async function createLocation(organizationId: string, actorId: string, input: SessionLocationInput): Promise<SessionLocationView> {
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(sessionLocations).values({ ...input, organizationId }).returning();
    await record(tx, { organizationId, entityType: "location", entityId: row.id, action: "created", newValues: input, actorId });
    return locationView(row);
  });
}

/** Sessions point to the location, so an edit shows on all of them, past ones too; the earlier values are in the history. A new address or map link is sent to the families booked there (M7), and those with an approved evaluation request are told. */
async function changeLocation(id: string, actorId: string, action: "edited" | "retired", next: Partial<typeof sessionLocations.$inferInsert>) {
  const { row, held } = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(sessionLocations).where(eq(sessionLocations.id, id)).for("update");
    if (!before) throw notFound();
    if (before.retiredAt) throw new SessionRuleError(409, "This location is retired.");
    const [row] = await tx.update(sessionLocations).set({ ...next, updatedAt: new Date() }).where(eq(sessionLocations.id, id)).returning();
    await record(tx, { organizationId: row.organizationId, entityType: "location", entityId: id, action, ...changes(before, next), actorId });
    const moved = row.address !== before.address || row.mapUrl !== before.mapUrl;
    if (moved) {
      const booked = await tx.select({ id: sessionBookings.id, athleteId: sessionBookings.athleteId, sessionId: sessionBookings.sessionId, startsAt: trainingSessions.startsAt })
        .from(sessionBookings).innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
        .where(and(eq(trainingSessions.locationId, id), eq(trainingSessions.status, "published"), gt(trainingSessions.endsAt, new Date()), eq(sessionBookings.status, "active")));
      await queueFamilyEmails(tx, "changed", row.organizationId, booked, {
        isUrgent: (b) => startsWithin12Hours(b.startsAt), earlier: { address: before.address, mapUrl: before.mapUrl }, version: row.updatedAt.toISOString(),
      });
    }
    return { row, held: moved ? await requestsHeldAt(tx, id) : [] };
  });
  void sendPlaceChangedEmails(held, row.updatedAt.toISOString());
  return locationView(row);
}

export const updateLocation = (id: string, actorId: string, input: SessionLocationInput) => changeLocation(id, actorId, "edited", input);
export const retireLocation = (id: string, actorId: string) => changeLocation(id, actorId, "retired", { retiredAt: new Date() });

export async function requireUsableLocation(tx: Transaction, organizationId: string, locationId: string) {
  const [row] = await tx.select({ id: sessionLocations.id }).from(sessionLocations)
    .where(and(eq(sessionLocations.id, locationId), eq(sessionLocations.organizationId, organizationId), isNull(sessionLocations.retiredAt)));
  if (!row) throw new SessionRuleError(400, "Choose another location. This one is retired or does not exist.");
}

// Sessions

const hasEnded = (row: SessionRow) => row.endsAt <= new Date();
export const hhmm = (time: string) => time.slice(0, 5); // Postgres returns seconds

/** Checks the instants Postgres derived, so after the write and inside its transaction */
export function refuseBadTimes(row: SessionRow) {
  // A local time in the spring clock change does not exist and moves an hour later, which can pass the end time
  if (row.endsAt <= row.startsAt) {
    throw new SessionRuleError(400, `The clocks change during these times on ${row.sessionDate}. Choose other times.`);
  }
  if (hasEnded(row)) throw new SessionRuleError(400, `${dateText(row.sessionDate)}, ${hhmm(row.startTime)}: that time has already ended. Choose a later date or time.`);
}

/** The time zone in the organization's settings. Set whenever Sessions is on (a database CHECK). */
export async function organizationTimeZone(tx: Transaction | typeof db, organizationId: string): Promise<string> {
  const [settings] = await tx.select({ timeZone: sessionSettings.timeZone }).from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId));
  if (!settings?.timeZone) throw notFound();
  return settings.timeZone;
}

/** Booked athletes without a waiver on file, per session of one organization */
async function countMissingWaivers(tx: Transaction | typeof db, sessions: SessionRow[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (sessions.length === 0) return counts;
  const booked = await activeBookings(tx, inArray(sessionBookings.sessionId, sessions.map((s) => s.id)));
  const onFile = await waiversOnFile(tx, sessions[0].organizationId, booked);
  for (const b of booked) if (!onFile.has(b.id)) counts.set(b.sessionId, (counts.get(b.sessionId) ?? 0) + 1);
  return counts;
}

export async function selectViews(tx: Transaction | typeof db, where: ReturnType<typeof and>): Promise<CoachSessionView[]> {
  const answered = (reply: BookingReply) => sql<number>`count(*) FILTER (WHERE ${sessionBookings.status} = 'active' AND ${currentReplySql} = ${reply})`.mapWith(Number);
  const rows = await tx.select({
    session: trainingSessions,
    location: sessionLocations,
    yes: answered("yes"),
    no: answered("no"),
    bookedCount: sql<number>`count(*) FILTER (WHERE ${sessionBookings.status} = 'active')`.mapWith(Number),
    everBooked: sql<boolean>`count(${sessionBookings.id}) > 0`.mapWith(Boolean),
    waitingRequests: sql<number>`(SELECT count(*) FROM evaluation_requests r WHERE r.session_id = training_sessions.id AND (r.status = 'requested' OR ${holdsPlace("r")}))`.mapWith(Number),
  })
    .from(trainingSessions)
    .innerJoin(sessionLocations, eq(sessionLocations.id, trainingSessions.locationId))
    .leftJoin(sessionBookings, eq(sessionBookings.sessionId, trainingSessions.id))
    .where(where)
    .groupBy(trainingSessions.id, sessionLocations.id)
    .orderBy(asc(trainingSessions.startsAt), asc(trainingSessions.name), asc(trainingSessions.id));
  const missing = await countMissingWaivers(tx, rows.map((r) => r.session));
  return rows.map(({ session: s, location, bookedCount, yes, no, everBooked, waitingRequests }) => ({
    id: s.id, organizationId: s.organizationId, name: s.name, focus: s.focus, levels: s.levels, location: locationView(location),
    sessionDate: s.sessionDate, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime), timeZone: s.timeZone, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString(), spots: s.spots,
    bookingMode: s.bookingMode, hidden: s.hidden, status: s.status, programId: s.programId, repeatId: s.repeatId, repeatSlot: s.repeatSlot, bookedCount, replies: { yes, no, none: bookedCount - yes - no }, missingWaivers: missing.get(s.id) ?? 0, everBooked, waitingRequests,
    ended: hasEnded(s), updatedAt: s.updatedAt.toISOString(),
  }));
}

/** The organization a session belongs to */
export async function sessionOrganizationId(id: string): Promise<string | undefined> {
  return (await db.select({ organizationId: trainingSessions.organizationId }).from(trainingSessions).where(eq(trainingSessions.id, id)))[0]?.organizationId;
}

export async function getSession(id: string, tx: Transaction | typeof db = db): Promise<CoachSessionView> {
  const [view] = await selectViews(tx, eq(trainingSessions.id, id));
  if (!view) throw notFound();
  return view;
}

/** The week (Monday to Sunday) that holds `date`, or this week in the organization's time zone; `weeks` of them from there */
export async function listWeek(organizationId: string, date?: string, weeks = 1): Promise<CoachSessionWeek> {
  const timeZone = await organizationTimeZone(db, organizationId);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const weekStart = mondayOf(date ?? today);
  const sessions = await selectViews(db, and(
    eq(trainingSessions.organizationId, organizationId),
    gte(trainingSessions.sessionDate, weekStart),
    lt(trainingSessions.sessionDate, addDays(weekStart, 7 * weeks)),
  ));
  return { timeZone, today, weekStart, sessions };
}

type SharedValues = Pick<SessionCreateInput, "name" | "focus" | "levels" | "bookingMode" | "hidden">;
type DateValues = Pick<SessionCreateInput, "sessionDate" | "startTime" | "endTime" | "locationId" | "spots"> & { repeatId?: string; repeatSlot?: number };

/** One session per date (S4) */
export async function insertSessions(tx: Transaction, organizationId: string, actorId: string, shared: SharedValues, dates: DateValues[], publish: boolean): Promise<CoachSessionView[]> {
  const timeZone = await organizationTimeZone(tx, organizationId);
  for (const locationId of new Set(dates.map((d) => d.locationId))) await requireUsableLocation(tx, organizationId, locationId);
  const values = dates.map((d) => ({ ...shared, ...d, timeZone, status: publish ? "published" as const : "draft" as const }));
  const rows = await tx.insert(trainingSessions).values(values.map((v) => ({ ...v, organizationId, createdBy: actorId }))).returning();
  rows.forEach(refuseBadTimes);
  // Postgres returns the rows in the order of the values
  await record(tx, rows.map((row, i) => ({ organizationId, entityType: "session" as const, entityId: row.id, sessionId: row.id, action: "created", newValues: values[i], actorId })));
  return selectViews(tx, inArray(trainingSessions.id, rows.map((row) => row.id)));
}

/** A list, like the answer for a repeat */
export const createSession = (organizationId: string, actorId: string, { publish, sessionDate, startTime, endTime, locationId, spots, ...shared }: SessionCreateInput): Promise<CoachSessionView[]> =>
  db.transaction((tx) => insertSessions(tx, organizationId, actorId, shared, [{ sessionDate, startTime, endTime, locationId, spots }], publish));

/** An ended session is locked (M11), and a cancellation cannot be undone */
export function requireOpenForChanges(row: SessionRow, isOneOfMany = false) {
  const which = isOneOfMany ? `The session on ${dateText(row.sessionDate)}` : "This session";
  if (row.status === "cancelled") throw isOneOfMany ? new SessionRuleError(409, `${which} is already cancelled. Reload the page.`) : sessionCancelled();
  if (hasEnded(row)) throw new SessionRuleError(409, `${which} has ended, so its details are locked.`);
}

/** A booking of any status */
async function wasEverBooked(tx: Transaction, sessionId: string): Promise<boolean> {
  return (await tx.select({ id: sessionBookings.id }).from(sessionBookings).where(eq(sessionBookings.sessionId, sessionId)).limit(1)).length > 0;
}

/** Later than the previous save, also within one millisecond */
export const savedAt = (before: SessionRow) => new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1));

/** Families are told about these. The instants, so a new time zone that moves the start counts too. */
export const placeOrTimeChanged = (before: SessionRow, after: SessionRow) =>
  after.startsAt.getTime() !== before.startsAt.getTime() || after.endsAt.getTime() !== before.endsAt.getTime() || after.locationId !== before.locationId;

export type SessionValues = Partial<Pick<SessionRow, "name" | "focus" | "levels" | "locationId" | "sessionDate" | "startTime" | "endTime" | "spots" | "bookingMode" | "hidden" | "status" | "timeZone">>;

/** Another local date or time than the saved one */
export const timeMoves = (before: SessionRow, next: SessionValues) =>
  (next.sessionDate ?? before.sessionDate) !== before.sessionDate || hhmm(next.startTime ?? before.startTime) !== hhmm(before.startTime) || hhmm(next.endTime ?? before.endTime) !== hhmm(before.endTime);

/** Writes new values with their history. The caller holds the session, checked the rules and queues the emails. */
export async function saveSession(tx: Transaction, before: SessionRow, values: SessionValues, actorId: string): Promise<SessionRow> {
  // Unless the coach enters a new date or time, the session stays at the same moment, also after the organization changed its zone
  const next = { ...values, timeZone: values.timeZone ?? (timeMoves(before, values) ? await organizationTimeZone(tx, before.organizationId) : before.timeZone) };
  const [row] = await tx.update(trainingSessions).set({ ...next, updatedAt: savedAt(before) }).where(eq(trainingSessions.id, before.id)).returning();
  refuseBadTimes(row);
  await record(tx, {
    organizationId: row.organizationId, entityType: "session", entityId: row.id, sessionId: row.id, action: row.status === before.status ? "edited" : "published",
    ...changes({ ...before, startTime: hhmm(before.startTime), endTime: hhmm(before.endTime) }, next), actorId,
  });
  return row;
}

type ActiveBooking = Awaited<ReturnType<typeof activeBookings>>[number];

/** B2: nobody loses the level they were booked for, and attendance taken never belongs to a session that is still to come. booked: the active bookings of this session. */
export function refuseMoveWithBookings(before: SessionRow, after: SessionRow, booked: ActiveBooking[]) {
  const wrong = booked.filter((b) => losesLevel(b, before, after));
  if (wrong.length > 0) {
    throw new SessionRuleError(409, `No longer fits the session on ${dateText(after.sessionDate)} after the change: ${wrong.map((b) => b.name).join(", ")}. Choose another date or other levels, or remove the athlete first.`, "wrong_level");
  }
  if (checkInOpensAt(after.startsAt) > new Date() && (after.attendanceDoneAt || booked.some((b) => b.checkedInAt))) {
    throw new SessionRuleError(409, `Attendance was already taken for ${dateText(before.sessionDate)}. Undo the check-ins, and reopen attendance if it is marked done, before you move this session.`);
  }
}

/** M1: athletes added to a draft are told when it is published. M7: a new date, time or location is sent to booked families; other edits are not. */
async function queueEditEmails(tx: Transaction, before: SessionRow, after: SessionRow) {
  const published = before.status === "draft" && after.status === "published";
  if (after.status !== "published" || !(published || placeOrTimeChanged(before, after))) return;
  const booked = await tx.select().from(sessionBookings).where(and(eq(sessionBookings.sessionId, after.id), eq(sessionBookings.status, "active")));
  if (published) return queueFamilyEmails(tx, "booked", after.organizationId, booked);
  const [place] = await tx.select({ address: sessionLocations.address, mapUrl: sessionLocations.mapUrl }).from(sessionLocations).where(eq(sessionLocations.id, before.locationId));
  await queueFamilyEmails(tx, "changed", after.organizationId, booked, {
    isUrgent: () => startsWithin12Hours(before.startsAt) || startsWithin12Hours(after.startsAt),
    earlier: { startsAt: before.startsAt.toISOString(), endsAt: before.endsAt.toISOString(), ...place }, version: after.updatedAt.toISOString(),
  });
}

/** Changes one date (M3). Bookings always stay, also with fewer spots (M8) or a switch to coach-assigned (M10). */
export async function updateSession(id: string, actorId: string, { publish, updatedAt, ...input }: SessionUpdateInput): Promise<CoachSessionView> {
  return db.transaction(async (tx) => {
    const before = await lockSession(tx, id);
    requireOpenForChanges(before);
    if (before.updatedAt.getTime() !== Date.parse(updatedAt)) {
      throw new SessionRuleError(409, "Someone else changed this session. Reload the page to see their changes, then make yours again.", "stale");
    }
    if (before.programId && input.bookingMode !== "coach_assigned") throw new SessionRuleError(409, "A program session is always coach-assigned.");
    if (before.programId && !sameValue(input.levels, before.levels)) throw new SessionRuleError(409, "The program sets the levels.");
    if (input.locationId !== before.locationId) await requireUsableLocation(tx, before.organizationId, input.locationId);

    // The families asked for this time and place, and for one of the levels
    const levelRemoved = before.levels.some((level) => !input.levels.includes(level));
    if ((timeMoves(before, input) || input.locationId !== before.locationId || input.bookingMode !== before.bookingMode || levelRemoved) && (await hasWaitingRequests(tx, id))) {
      throw new SessionRuleError(409, "Families requested or were invited to this session, so its date, time, location and booking cannot change, and no level can be removed. Cancel it and create another one.", "has_requests");
    }
    const row = await saveSession(tx, before, { ...input, status: publish ? "published" : before.status }, actorId);
    refuseMoveWithBookings(before, row, await activeBookings(tx, eq(sessionBookings.sessionId, id)));
    await queueEditEmails(tx, before, row);
    return getSession(id, tx);
  });
}

/** The caller holds the session and sends the emails. Returns the bookings that ended. */
export async function cancelLocked(tx: Transaction, { id, organizationId, status }: SessionRow, actorId: string) {
  const now = new Date();
  await tx.update(trainingSessions).set({ status: "cancelled", cancelledAt: now, cancelledBy: actorId, updatedAt: now }).where(eq(trainingSessions.id, id));
  await record(tx, { organizationId, entityType: "session", entityId: id, sessionId: id, action: "cancelled", ...changes({ status }, { status: "cancelled" }), actorId });
  return endBookings(tx, eq(sessionBookings.sessionId, id), "session_cancelled", { type: "coach", id: actorId });
}

/**
 * The sessions stay in the history (M5). Their bookings end with the reason session_cancelled, so they never count as
 * absences. Each family gets one email; note: the coach's line in it (E4). The caller holds the sessions, and sends the
 * emails about the declined requests after the commit.
 */
export async function cancelSessions(tx: Transaction, rows: SessionRow[], actorId: string, note?: string | null): Promise<DeclinedRequests[]> {
  rows.forEach((row) => requireOpenForChanges(row, rows.length > 1));
  const ended = [];
  const declined: DeclinedRequests[] = [];
  for (const row of rows) {
    const bookings = await cancelLocked(tx, row, actorId);
    if (row.status === "published") ended.push(...bookings); // families never heard of a draft
    declined.push({ sessionId: row.id, declined: await declineRequests(tx, row.id) });
  }
  const urgent = new Set(rows.filter((row) => startsWithin12Hours(row.startsAt)).map((row) => row.id));
  if (ended.length > 0) await queueFamilyEmails(tx, "cancelled", rows[0].organizationId, ended, { isUrgent: (b) => urgent.has(b.sessionId), note: note ?? undefined });
  return declined;
}

export async function cancelSession(id: string, actorId: string, note?: string | null): Promise<CoachSessionView> {
  const { view, declined } = await db.transaction(async (tx) => {
    const declined = await cancelSessions(tx, [await lockSession(tx, id)], actorId, note);
    return { declined, view: await getSession(id, tx) };
  });
  void sendDeclinedEmails(declined, { note });
  return view;
}

/** Only a session nobody was ever booked on (M6); a program date is cancelled instead */
export async function deleteSession(id: string, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await lockSession(tx, id);
    if (before.programId) throw new SessionRuleError(409, "A program session cannot be deleted. Cancel it instead.");
    if (await wasEverBooked(tx, id)) throw new SessionRuleError(409, "An athlete was booked on this session, so it cannot be deleted. Cancel it instead.");
    if (await hasWaitingRequests(tx, id)) throw new SessionRuleError(409, "Families requested or were invited to this session, so it cannot be deleted. Cancel it instead.", "has_requests");
    await tx.delete(trainingSessions).where(eq(trainingSessions.id, id));
    await record(tx, { organizationId: before.organizationId, entityType: "session", entityId: id, action: "deleted", earlierValues: before, actorId });
  });
}
