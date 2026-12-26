/**
 * Repeating sessions outside programs (AM-FEAT-038, S4 and M3): several linked dates created, changed, cancelled or added
 * at once.
 *
 * The caller's access is checked by the routes. The dates share repeat_id; there is no parent row, so an advisory lock
 * makes the changes of one repeat take turns (a row lock does not see dates that are being added). Lock order: that
 * lock, the sessions by id, their athletes, the bookings. repeat_id has no foreign key: every query on it also filters
 * the organization.
 */

import crypto from "crypto";
import { and, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { db } from "../db";
import { sessionBookings, trainingSessions } from "@shared/schema";
import { addDays, mondayOf, type CoachSessionView } from "@shared/training-sessions";
import {
  overlapOnDay, type RepeatCancelInput, type RepeatChangeInput, type RepeatChangePlan, type RepeatClash, type RepeatCreateInput, type RepeatDate, type RepeatExtendInput, type RepeatField,
  type RepeatStayReason,
} from "@shared/session-repeats";
import { hasWaitingRequests, sendDeclinedEmails } from "./evaluation-request-service";
import { activeBookings, lockAthletesOf } from "./session-booking-service";
import { confirmed, dateText, lockSession, notFound, planIdOf, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { queueFamilyEmails, startsWithin12Hours } from "./session-email-service";
import {
  cancelSessions, hhmm, insertSessions, organizationTimeZone, placeOrTimeChanged, refuseMoveWithBookings, requireOpenForChanges, requireUsableLocation, sameValue, saveSession, selectViews, timeMoves,
  type SessionValues,
} from "./training-session-service";

const SLOTS_MAX = 14;

const inRepeat = ({ organizationId, repeatId }: { organizationId: string; repeatId: string }) =>
  and(eq(trainingSessions.repeatId, repeatId), eq(trainingSessions.organizationId, organizationId));

/** The session in the URL and every date of its repeat, locked. Only itself when it is not linked. */
async function lockRepeat(tx: Transaction, id: string): Promise<{ opened: SessionRow; rows: SessionRow[] }> {
  const [found] = await tx.select({ organizationId: trainingSessions.organizationId, repeatId: trainingSessions.repeatId }).from(trainingSessions).where(eq(trainingSessions.id, id));
  if (!found) throw notFound();
  const { organizationId, repeatId } = found;
  if (repeatId) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`session-repeat:${repeatId}`}))`);
  const rows = repeatId
    ? await tx.select().from(trainingSessions).where(inRepeat({ organizationId, repeatId })).orderBy(trainingSessions.id).for("no key update")
    : [await lockSession(tx, id)];
  const opened = rows.find((row) => row.id === id);
  if (!opened) throw notFound();
  // It became a repeat while this waited for the row
  if (opened.repeatId !== repeatId) throw stale();
  return { opened, rows };
}

const stale = () => new SessionRuleError(409, "Someone else changed these sessions. Reload the page to see their changes, then make yours again.", "stale");

/** The linked dates in time order, or the one session when it is not linked */
export async function listRepeat(id: string): Promise<CoachSessionView[]> {
  const [session] = await db.select().from(trainingSessions).where(eq(trainingSessions.id, id));
  if (!session) throw notFound();
  const { organizationId, repeatId } = session;
  return selectViews(db, repeatId ? inRepeat({ organizationId, repeatId }) : and(eq(trainingSessions.id, id)));
}

/** Exactly the dates the coach kept */
export const createRepeat = (organizationId: string, actorId: string, { publish, dates, ...shared }: RepeatCreateInput): Promise<CoachSessionView[]> => {
  const repeatId = crypto.randomUUID();
  return db.transaction((tx) => insertSessions(tx, organizationId, actorId, shared, dates.map(({ slot, ...date }) => ({ ...date, repeatId, repeatSlot: slot })), publish));
};

/** Sessions of the organization at the same location at the same time. Local dates and times, as the coach sees them. */
export async function findClashes(organizationId: string, dates: RepeatDate[]): Promise<RepeatClash[]> {
  const days = dates.map((d) => d.sessionDate).sort();
  const others = await db.select().from(trainingSessions).where(and(
    eq(trainingSessions.organizationId, organizationId), ne(trainingSessions.status, "cancelled"), inArray(trainingSessions.locationId, [...new Set(dates.map((d) => d.locationId))]),
    gte(trainingSessions.sessionDate, days[0]), lte(trainingSessions.sessionDate, days[days.length - 1]),
  )).orderBy(trainingSessions.startsAt, trainingSessions.id);
  return dates.flatMap((d) => others.map(localTimes).filter((o) => o.locationId === d.locationId && overlapOnDay(o, d)).map((o) => ({
    sessionDate: d.sessionDate, startTime: d.startTime, name: o.name, otherStartTime: o.startTime, otherEndTime: o.endTime,
  })));
}

const localTimes = (row: SessionRow) => ({ ...row, startTime: hhmm(row.startTime), endTime: hhmm(row.endTime) });

/** changed: only an overlap with one of these counts */
function refuseOverlaps(rows: SessionRow[], changed: Set<string>) {
  const live = rows.filter((row) => row.status !== "cancelled").map(localTimes).sort((a, b) => a.sessionDate.localeCompare(b.sessionDate));
  const clash = live.find((a) => changed.has(a.id) && live.some((b) => a.id !== b.id && overlapOnDay(a, b)));
  if (clash) throw new SessionRuleError(409, `Two sessions of this repeat would overlap on ${dateText(clash.sessionDate)}. Choose other times.`, "overlap");
}

/** More dates with the name, focus, levels and booking of the session in the URL, which becomes a repeat when it is not one yet */
export const extendRepeat = (id: string, actorId: string, { dates, publish, lastDate }: RepeatExtendInput): Promise<CoachSessionView[]> => db.transaction(async (tx) => {
  const { opened, rows } = await lockRepeat(tx, id);
  if (opened.programId) throw new SessionRuleError(409, "A program date cannot repeat. Change the program instead.");
  if (rows.some((row) => row.sessionDate > lastDate)) throw stale();
  const { organizationId, name, focus, levels, bookingMode, hidden } = opened;
  let { repeatId } = opened;
  if (!repeatId) {
    repeatId = crypto.randomUUID();
    await tx.update(trainingSessions).set({ repeatId, repeatSlot: 0 }).where(eq(trainingSessions.id, id));
  }
  const slotOf = matchSlots(rows, dates);
  const added = await insertSessions(tx, organizationId, actorId, { name, focus, levels, bookingMode, hidden }, dates.map(({ slot, ...date }) => ({ ...date, repeatId: repeatId!, repeatSlot: slotOf(slot) })), publish);
  refuseOverlaps(await tx.select().from(trainingSessions).where(inRepeat({ organizationId, repeatId })), new Set(added.map((s) => s.id)));
  return added;
});

const dayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** The new dates continue the weekly time on the same day, the one with the same start time first. Another day is a new weekly time. */
function matchSlots(rows: SessionRow[], dates: RepeatDate[]): (slot: number) => number {
  const last = new Map<number, SessionRow>();
  for (const row of [...rows].sort((a, b) => a.sessionDate.localeCompare(b.sessionDate))) last.set(row.repeatSlot ?? 0, row);
  const wanted = new Map(dates.map((d) => [d.slot, d]));
  const found = new Map<number, number>();
  for (const sameTime of [true, false]) {
    for (const [slot, d] of wanted) {
      if (found.has(slot)) continue;
      const match = [...last].find(([, row]) => dayOf(row.sessionDate) === dayOf(d.sessionDate) && (!sameTime || hhmm(row.startTime) === d.startTime));
      if (match) { found.set(slot, match[0]); last.delete(match[0]); }
    }
  }
  let next = Math.max(...rows.map((row) => row.repeatSlot ?? 0)) + 1;
  for (const slot of wanted.keys()) if (!found.has(slot)) found.set(slot, next++);
  if (next > SLOTS_MAX) throw new SessionRuleError(409, "This repeat has too many different weekly times. Create a new one instead.");
  return (slot) => found.get(slot)!;
}

/** All of them or none. Each family gets one email. */
export async function cancelRepeat(id: string, actorId: string, { sessionIds, note }: RepeatCancelInput): Promise<number> {
  const chosen = new Set(sessionIds);
  const declined = await db.transaction(async (tx) => {
    const { opened, rows } = await lockRepeat(tx, id);
    const sessions = rows.filter((row) => chosen.has(row.id));
    if (sessions.length !== chosen.size) throw new SessionRuleError(409, "One of these dates is not part of this repeat any more. Reload the page.", "stale");
    await lockAthletesOf(tx, opened.organizationId, sessionIds);
    return cancelSessions(tx, sessions, actorId, note);
  });
  void sendDeclinedEmails(declined, { note });
  return chosen.size;
}

/** What changes together. Compared and applied as one, so a date never gets a start after its own end, or hidden while it is open. */
const GROUPS: Array<{ field: Exclude<RepeatField, "publish">; weekly: boolean; /** Families asked for these as they are */ asked: boolean; of: (s: SessionRow) => unknown }> = [
  { field: "time", weekly: true, asked: true, of: (s) => [dayOf(s.sessionDate), hhmm(s.startTime), hhmm(s.endTime), s.timeZone] },
  { field: "location", weekly: true, asked: true, of: (s) => s.locationId },
  { field: "spots", weekly: true, asked: false, of: (s) => s.spots },
  { field: "name", weekly: false, asked: false, of: (s) => s.name },
  { field: "focus", weekly: false, asked: false, of: (s) => s.focus },
  { field: "booking", weekly: false, asked: true, of: (s) => [s.bookingMode, s.hidden] },
];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * M3: what the coach changed on one date, for the later ones or all to come. Day, time, location and spots go to the same
 * weekly time; name, focus and booking to every one. A date with another value than this date had was changed on its own
 * and keeps it, unless includeChanged.
 */
export const changeRepeat = (id: string, actorId: string, { planId, scope, includeChanged, publish, updatedAt, ...input }: RepeatChangeInput): Promise<RepeatChangePlan> =>
  confirmed(planId, [id, scope, includeChanged, publish, updatedAt, input], async (tx) => {
    const { opened, rows } = await lockRepeat(tx, id);
    if (!opened.repeatId) throw new SessionRuleError(409, "This session does not repeat.");
    requireOpenForChanges(opened);
    if (opened.updatedAt.getTime() !== Date.parse(updatedAt)) throw stale();
    if (!sameValue(input.levels, opened.levels)) throw new SessionRuleError(409, "The levels can only change for one date at a time.");
    if (mondayOf(input.sessionDate) !== mondayOf(opened.sessionDate)) throw new SessionRuleError(409, "The new date is in another week. Change only this date, or choose a day in the same week.");
    const { organizationId } = opened;
    if (input.locationId !== opened.locationId) await requireUsableLocation(tx, organizationId, input.locationId);

    const timeZone = await organizationTimeZone(tx, organizationId);
    // Another day or time is meant in the zone of the organization
    const wanted = { ...opened, ...input, timeZone: timeMoves(opened, input) ? timeZone : opened.timeZone };
    const changed = GROUPS.filter((g) => !same(g.of(opened), g.of(wanted)));
    const now = new Date();
    const nowThere = now.toLocaleString("sv-SE", { timeZone });
    const targets = rows
      .filter((s) => s.id === id || (s.status !== "cancelled" && s.startsAt > now && (scope === "all" || s.startsAt >= opened.startsAt)))
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id));
    await lockAthletesOf(tx, organizationId, targets.map((s) => s.id));
    const booked = await activeBookings(tx, inArray(sessionBookings.sessionId, targets.map((s) => s.id)));

    const weekday = (Date.parse(input.sessionDate) - Date.parse(mondayOf(input.sessionDate))) / 86_400_000;
    const stays: RepeatChangePlan["stays"] = [];
    const saved: Array<{ before: SessionRow; after: SessionRow }> = [];
    for (const s of targets) {
      const stay = (reason: RepeatStayReason, fields: RepeatField[]) => {
        if (fields.length > 0) stays.push({ sessionId: s.id, sessionDate: s.sessionDate, startTime: hhmm(s.startTime), reason, fields });
      };
      const own = changed.filter((g) => !g.weekly || s.repeatSlot === opened.repeatSlot);
      const differs = includeChanged ? [] : own.filter((g) => !same(g.of(s), g.of(opened)) && !same(g.of(s), g.of(wanted)));
      stay("changed", differs.map((g) => g.field));
      let apply = own.filter((g) => !differs.includes(g) && !same(g.of(s), g.of(wanted)));

      const sessionDate = s.id === id ? input.sessionDate : addDays(mondayOf(s.sessionDate), weekday);
      const isPast = (g: (typeof GROUPS)[number]) => g.field === "time" && s.id !== id && `${sessionDate} ${input.startTime}` <= nowThere;
      stay("past", apply.filter(isPast).map((g) => g.field));
      apply = apply.filter((g) => !isPast(g));
      if (apply.some((g) => g.asked) && (await hasWaitingRequests(tx, s.id))) {
        stay("requests", apply.filter((g) => g.asked).map((g) => g.field));
        apply = apply.filter((g) => !g.asked);
      }

      const has = (field: RepeatField) => apply.some((g) => g.field === field);
      const next: SessionValues = {
        ...(has("time") && { sessionDate, startTime: input.startTime, endTime: input.endTime, timeZone }),
        ...(has("location") && { locationId: input.locationId }),
        ...(has("spots") && { spots: input.spots }),
        ...(has("name") && { name: input.name }),
        ...(has("focus") && { focus: input.focus }),
        ...(has("booking") && { bookingMode: input.bookingMode, hidden: input.hidden }),
        ...(publish && s.status === "draft" && { status: "published" as const }),
      };
      if (Object.keys(next).length === 0) continue;
      const after = await saveSession(tx, s, next, actorId);
      if (has("time")) refuseMoveWithBookings(s, after, booked.filter((b) => b.sessionId === s.id));
      saved.push({ before: s, after });
    }
    if (saved.length === 0 && stays.length === 0) throw new SessionRuleError(409, "Nothing would change on these dates.", "no_change");
    const after = new Map(saved.map((c) => [c.after.id, c.after]));
    refuseOverlaps(rows.map((row) => after.get(row.id) ?? row), new Set(saved.filter((c) => c.after.sessionDate !== c.before.sessionDate || c.after.startTime !== c.before.startTime || c.after.endTime !== c.before.endTime).map((c) => c.after.id)));

    const affected = booked.filter((b) => after.has(b.sessionId));
    return {
      basis: planIdOf([targets.map((s) => [s.id, s.updatedAt]), affected.map((b) => [b.sessionId, b.id]).sort()]),
      weeklyTimeFields: changed.filter((g) => g.weekly).map((g) => g.field),
      everyDayFields: [...changed.filter((g) => !g.weekly).map((g) => g.field), ...(publish && targets.some((s) => s.status === "draft") ? ["publish" as const] : [])],
      dates: saved.map((c) => ({ sessionId: c.after.id, from: c.before.sessionDate, to: c.after.sessionDate, startTime: hhmm(c.after.startTime) })),
      stays,
      athletes: new Set(affected.map((b) => b.id)).size,
      emailed: await queueChangeEmails(tx, organizationId, saved),
    };
  });

/** One email per family with the dates that moved or were published (M1, M7); other edits send none. Returns how many athletes it is about. */
async function queueChangeEmails(tx: Transaction, organizationId: string, saved: Array<{ before: SessionRow; after: SessionRow }>): Promise<number> {
  const told = saved.filter(({ before, after }) => after.status === "published" && (before.status === "draft" || placeOrTimeChanged(before, after)));
  if (told.length === 0) return 0;
  const moved = new Set(told.filter((c) => c.before.status !== "draft").map((c) => c.after.id));
  const urgent = new Set(told.filter((c) => (moved.has(c.after.id) && startsWithin12Hours(c.before.startsAt)) || startsWithin12Hours(c.after.startsAt)).map((c) => c.after.id));
  const bookings = await tx.select().from(sessionBookings).where(and(inArray(sessionBookings.sessionId, told.map((c) => c.after.id)), eq(sessionBookings.status, "active")));
  // An athlete who was only on drafts hears of the dates for the first time
  const movedAthletes = new Set(bookings.filter((b) => moved.has(b.sessionId)).map((b) => b.athleteId));
  const options = { isUrgent: (b: { sessionId: string }) => urgent.has(b.sessionId), version: told[0].after.updatedAt.toISOString() };
  await queueFamilyEmails(tx, "repeat_changed", organizationId, bookings.filter((b) => movedAthletes.has(b.athleteId)), options);
  await queueFamilyEmails(tx, "booked", organizationId, bookings.filter((b) => !movedAthletes.has(b.athleteId)), options);
  return new Set(bookings.map((b) => b.athleteId)).size;
}
