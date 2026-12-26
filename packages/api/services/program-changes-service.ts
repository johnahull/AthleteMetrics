/**
 * Changes to a program with athletes in it (AM-FEAT-038): an athlete's weekly times (G8), make-up dates (G9), removal
 * (G10) and a program's weekly time (G14).
 *
 * The caller's access is checked by the routes. Same lock order as training-program-service.ts, and every booking goes
 * through session-booking-service.ts. A coach sees what a change does before it is saved: the preview and the save run the
 * same code, and planId tells whether the answer is still the one the coach saw.
 */

import { and, asc, eq, gt, gte, inArray, isNull, lte, ne, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { programEnrollments, sessionBookings, sessionSeries, sessionStandingSpots, trainingSessions, userOrganizations, users } from "@shared/schema";
import { todayIn } from "@shared/session-athletes";
import { addDays, mondayOf } from "@shared/training-sessions";
import {
  dateInWeek, timesOverlap, type MakeupInput, type MakeupPlan, type TimesChangeInput, type TimesPlan, type TimesPreviewInput, type WeeklyTimeChangeInput, type WeeklyTimeChangePlan,
} from "@shared/training-programs";
import { activeBookings, bookAthlete, closeSpots, endBookings, endEnrollment, lockMember, losesLevel } from "./session-booking-service";
import { notFound, record, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { queueFamilyEmails, startsWithin12Hours } from "./session-email-service";
import {
  addSpots, bookDates, chosenGroups, dateText, describePlan, lastDay, lockProgram, planChanged, planIdOf, programDates, resolveDates, weeklyTimesOf, withNewPause,
} from "./training-program-service";
import { cancelLocked, changes, hhmm, organizationTimeZone, refuseBadTimes, requireUsableLocation } from "./training-session-service";

type Enrollment = typeof programEnrollments.$inferSelect;
type BookingRow = typeof sessionBookings.$inferSelect;

class NotConfirmed extends Error {}

/** Runs the change and says what it did. It is kept only with the planId of that same answer; without one this is the preview. */
async function confirmed<T extends object>(planId: string | undefined, input: unknown, change: (tx: Transaction) => Promise<T>): Promise<T & { planId: string }> {
  let plan!: T & { planId: string };
  try {
    await db.transaction(async (tx) => {
      const result = await change(tx);
      plan = { planId: planIdOf([input, result]), ...result };
      if (plan.planId !== planId) throw new NotConfirmed();
    });
  } catch (error) {
    if (!(error instanceof NotConfirmed)) throw error;
    if (planId) throw planChanged(plan);
  }
  return plan;
}

/** One email with every date to come in the program (G8, G14), or with what ended when no date is left */
async function queueNewDates(tx: Transaction, organizationId: string, programId: string, athleteIds: string[], ended: BookingRow[], urgent: Set<string>) {
  const upcoming = (await tx.select({ booking: sessionBookings }).from(sessionBookings).innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .where(and(eq(trainingSessions.programId, programId), gt(trainingSessions.startsAt, new Date()), inArray(sessionBookings.athleteId, athleteIds), eq(sessionBookings.status, "active"))))
    .map((r) => r.booking);
  const isUrgent = (b: BookingRow) => urgent.has(b.athleteId);
  await queueFamilyEmails(tx, "times_changed", organizationId, upcoming, { isUrgent, version: new Date().toISOString() });
  await queueFamilyEmails(tx, "removed", organizationId, ended.filter((b) => !upcoming.some((o) => o.athleteId === b.athleteId)), { isUrgent });
}

// One athlete

/** The enrollment and the first day of the change. The caller holds the program. */
async function currentEnrollment(tx: Transaction, { id: programId, organizationId }: { id: string; organizationId: string }, enrollmentId: string, fromDate: string) {
  const [enrollment] = await tx.select().from(programEnrollments).where(and(eq(programEnrollments.id, enrollmentId), eq(programEnrollments.programId, programId)));
  if (!enrollment) throw notFound();
  const until = enrollment.endedOn ?? enrollment.endDate;
  const today = todayIn(await organizationTimeZone(tx, organizationId));
  if (until <= today) throw new SessionRuleError(409, "This enrollment is over.", "over");
  if (fromDate < today) throw new SessionRuleError(400, "Choose today or a later day. Past dates stay as they are.");
  const from = fromDate > enrollment.startDate ? fromDate : enrollment.startDate;
  if (from >= until) throw new SessionRuleError(409, until <= enrollment.startDate ? "This enrollment is over." : `The athlete's last day in the program is ${dateText(addDays(until, -1))}. Choose an earlier day.`, "over");
  return { enrollment, from, until };
}

/** After the athlete's lock: leaving the organization and a merge change the enrollment without the program's lock */
async function requireUnchanged(tx: Transaction, enrollment: Enrollment) {
  const [now] = await tx.select().from(programEnrollments).where(eq(programEnrollments.id, enrollment.id)).for("no key update");
  if (JSON.stringify(now) !== JSON.stringify(enrollment)) throw new SessionRuleError(409, "This enrollment changed at the same moment. Reload the page.", "stale");
}

/** G10. Dates that started stay as history, and so do open sessions. */
export async function removeFromProgram(programId: string, enrollmentId: string, actorId: string, fromDate: string): Promise<void> {
  await db.transaction(async (tx) => {
    const program = await lockProgram(tx, programId);
    const { enrollment, from } = await currentEnrollment(tx, program, enrollmentId, fromDate);
    const { athleteId } = enrollment;
    // From the requested day, not the start: a change of the weekly time can move a date before it (G14). Every one of
    // the program, booked or not, so this waits for a booking in progress.
    const sessions = await tx.select({ id: trainingSessions.id }).from(trainingSessions).where(and(
      eq(trainingSessions.programId, programId), gte(trainingSessions.sessionDate, fromDate), gt(trainingSessions.startsAt, new Date()),
    )).orderBy(trainingSessions.id).for("no key update");
    await lockMember(tx, program.organizationId, athleteId);
    await requireUnchanged(tx, enrollment);

    // Except the dates of another enrollment that still runs then. Without an enrollment: a date the coach gave back or added alone.
    const other = alias(programEnrollments, "other");
    const otherEnd = sql`COALESCE(${other.endedOn}, ${other.endDate})`;
    const bookings = await tx.select({ id: sessionBookings.id }).from(sessionBookings).innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId)).where(and(
      inArray(trainingSessions.id, sessions.map((s) => s.id)), eq(sessionBookings.athleteId, athleteId),
      notExists(tx.select({ id: other.id }).from(other).where(and(
        eq(other.programId, programId), eq(other.athleteId, athleteId), ne(other.id, enrollmentId), sql`${otherEnd} > ${fromDate}::date`,
        or(eq(other.id, sessionBookings.enrollmentId), and(
          isNull(sessionBookings.enrollmentId), lte(other.startDate, trainingSessions.sessionDate), sql`${trainingSessions.sessionDate} < ${otherEnd}`,
        )),
      ))),
    ));

    const actor = { type: "coach" as const, id: actorId };
    await endEnrollment(tx, enrollment, from, "removed_by_coach", actor);
    // A checked-in athlete is there: that date stays
    const ended = await endBookings(tx, and(inArray(sessionBookings.id, bookings.map((b) => b.id)), isNull(sessionBookings.checkedInAt)), "removed_by_coach", actor);
    await queueFamilyEmails(tx, "removed", program.organizationId, ended);
  });
}

/**
 * G8. Dates of a weekly time the athlete keeps are not touched. For a new one, a date the family cancelled or the coach
 * removed earlier stays that way.
 */
async function planTimes(tx: Transaction, programId: string, enrollmentId: string, { fromDate, weeklyTimeIds }: TimesPreviewInput) {
  const program = await lockProgram(tx, programId);
  const { enrollment, from, until } = await currentEnrollment(tx, program, enrollmentId, fromDate);
  const isChosen = chosenGroups(await weeklyTimesOf(tx, [programId]), weeklyTimeIds);
  const dates = await programDates(tx, program, enrollment.athleteId, from, until);
  await requireUnchanged(tx, enrollment);

  const spots = await tx.select().from(sessionStandingSpots).where(eq(sessionStandingSpots.enrollmentId, enrollmentId));
  const dayOf = new Map(dates.weeklyTimes.map((t) => [t.id, t.dayOfWeek]));
  const own = dates.own.filter((b) => !b.enrollmentId || b.enrollmentId === enrollmentId);
  /**
   * The athlete already has this weekly time in that week, whether or not they are booked. A change of the weekly time
   * (G14) can move a date out of their period within its week; then their booking tells.
   */
  const hasTime = (weeklyTimeId: string, week: string) => {
    const date = dateInWeek(dayOf.get(weeklyTimeId)!, week);
    const booked = own.some((b) => b.endReason !== "times_changed" && b.sessionId === dates.sessionIds.get(`${weeklyTimeId}:${week}`));
    return spots.some((s) => s.seriesId === weeklyTimeId && ((s.fromDate <= date && date < (s.toDate ?? until))
      || (booked && mondayOf(s.fromDate) <= week && (!s.toDate || week < s.toDate))));
  };
  const all = dates.all.map((d) => {
    const last = own.filter((b) => b.sessionId === dates.sessionIds.get(d.key)).pop();
    return (d.status === "book" || d.status === "full") && (last?.endReason === "cancelled_by_family" || last?.endReason === "removed_by_coach") ? { ...d, status: last.endReason, wrongLevel: undefined } : d;
  });
  const chosen = all.filter((d) => isChosen(d.weeklyTimeId));
  const keptWeeks = new Set([
    ...chosen, ...dates.sessions.filter(({ session: s }) => isChosen(s.seriesId!)).map(({ session: s }) => ({ weeklyTimeId: s.seriesId!, week: s.seriesWeek! })),
  ].filter((d) => hasTime(d.weeklyTimeId, d.week)).map((d) => d.week));

  const now = new Date();
  const removed = dates.sessions.flatMap(({ session: s, location }) => {
    const booking = own.find((b) => b.sessionId === s.id && b.status === "active" && !b.checkedInAt);
    if (!booking || isChosen(s.seriesId!) || s.sessionDate < fromDate || s.startsAt <= now) return [];
    // A date that stood in for a full one goes, unless the athlete keeps a weekly time in that week
    const had = hasTime(s.seriesId!, s.seriesWeek!);
    if (!had && (!booking.enrollmentId || keptWeeks.has(s.seriesWeek!))) return [];
    return [{ booking, startsAt: s.startsAt, date: { key: s.id, weeklyTimeId: s.seriesId!, sessionDate: s.sessionDate, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime), location } }];
  }).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());

  const shown = chosen.filter((d) => !hasTime(d.weeklyTimeId, d.week) || ["already_booked", "cancelled_by_family", "removed_by_coach"].includes(d.status));
  if (removed.length === 0 && shown.every((d) => hasTime(d.weeklyTimeId, d.week))) throw new SessionRuleError(409, "The athlete already has these weekly times.", "no_change");
  const plan: TimesPlan = await describePlan(tx, program, { ...dates, all }, shown, isChosen, [programId, enrollmentId, from, [...weeklyTimeIds].sort()], { endDate: until, otherPrograms: [], removed: removed.map((r) => r.date) });
  return { program, enrollment, from, until, dates, isChosen, plan, removed };
}

export const previewTimes = (programId: string, enrollmentId: string, input: TimesPreviewInput): Promise<TimesPlan> =>
  db.transaction(async (tx) => (await planTimes(tx, programId, enrollmentId, input)).plan);

/** Saves what the coach saw, or nothing. The end of the enrollment and its make-ups stay. */
export const changeTimes = (programId: string, enrollmentId: string, actorId: string, { planId, fullDates, ...input }: TimesChangeInput): Promise<void> => withNewPause(() => db.transaction(async (tx) => {
  const { program, enrollment, from, until, dates, isChosen, plan, removed } = await planTimes(tx, programId, enrollmentId, input);
  if (plan.planId !== planId) throw planChanged(plan);
  const answers = resolveDates(plan, fullDates);
  const { athleteId, organizationId } = enrollment;

  await closeSpots(tx, eq(sessionStandingSpots.enrollmentId, enrollmentId), from);
  // Ends said as dates: a renewal may have the open place in the same weekly time
  await addSpots(tx, enrollment, dates.weeklyTimes.filter((t) => isChosen(t.id)), from, until);
  await tx.update(programEnrollments).set({ overrides: [...new Set([...enrollment.overrides, ...answers.overrides])], updatedAt: new Date() }).where(eq(programEnrollments.id, enrollmentId));
  await record(tx, {
    organizationId, entityType: "enrollment", entityId: enrollmentId, athleteId, action: "times_changed",
    newValues: { fromDate: from, weeklyTimeIds: input.weeklyTimeIds, overrides: answers.overrides, notBooked: answers.notBooked }, actorId,
  });

  const ended = await endBookings(tx, inArray(sessionBookings.id, removed.map((r) => r.booking.id)), "times_changed", { type: "coach", id: actorId });
  const booked = await bookDates(tx, { program, dates, plan, answers, athleteId, enrollmentId, actorId });
  const starts = booked.length === 0 ? [] : await tx.select({ startsAt: trainingSessions.startsAt }).from(trainingSessions).where(inArray(trainingSessions.id, booked.map((b) => b.sessionId)));
  const urgent = [...removed, ...starts].some((s) => startsWithin12Hours(s.startsAt));
  await queueNewDates(tx, organizationId, programId, [athleteId], ended, new Set(urgent ? [athleteId] : []));
}));

// The program

/** G9: a new date for one the coach cancelled, with the athletes who were booked on it, also after their end date */
export const addMakeup = (programId: string, actorId: string, { planId, ...input }: MakeupInput): Promise<MakeupPlan> => confirmed(planId, [programId, input], async (tx) => {
  const { sessionId, ...place } = input;
  const program = await lockProgram(tx, programId);
  const { organizationId } = program;
  const [source] = await tx.select().from(trainingSessions).where(and(eq(trainingSessions.id, sessionId), eq(trainingSessions.programId, programId))).for("no key update");
  if (!source) throw notFound();
  if (source.status !== "cancelled") throw new SessionRuleError(409, "Only a cancelled date gets a make-up date.");
  const [earlier] = await tx.select({ sessionDate: trainingSessions.sessionDate }).from(trainingSessions).where(eq(trainingSessions.makeupForSessionId, sessionId));
  if (earlier) throw new SessionRuleError(409, `This date already has a make-up date on ${dateText(earlier.sessionDate)}.`);
  if (place.locationId !== source.locationId) await requireUsableLocation(tx, organizationId, place.locationId);

  const values = { ...place, name: source.name, focus: source.focus, timeZone: await organizationTimeZone(tx, organizationId), programId, makeupForSessionId: sessionId, status: "published" as const };
  const [session] = await tx.insert(trainingSessions).values({
    ...values, organizationId, levels: program.levels, bookingMode: "coach_assigned", hidden: !program.shownPublicly, createdBy: actorId,
  }).returning();
  refuseBadTimes(session);
  if (session.startsAt <= new Date()) throw new SessionRuleError(400, "That time has already started. Choose a later date or time.");
  await record(tx, { organizationId, entityType: "session", entityId: session.id, sessionId: session.id, action: "created", newValues: values, actorId });

  const lost = await tx.selectDistinctOn([sessionBookings.athleteId], { athleteId: sessionBookings.athleteId, enrollmentId: sessionBookings.enrollmentId, name: users.fullName })
    .from(sessionBookings).innerJoin(users, eq(users.id, sessionBookings.athleteId))
    .where(and(eq(sessionBookings.sessionId, sessionId), eq(sessionBookings.endReason, "session_cancelled"))).orderBy(asc(sessionBookings.athleteId), asc(sessionBookings.enrollmentId));
  const placed: MakeupPlan["placed"] = [];
  const notPlaced: MakeupPlan["notPlaced"] = [];
  const bookings: BookingRow[] = [];
  for (const { athleteId, enrollmentId, name } of lost) {
    try {
      await lockMember(tx, organizationId, athleteId);
      const enrollments = await tx.select().from(programEnrollments).where(and(eq(programEnrollments.programId, programId), eq(programEnrollments.athleteId, athleteId)));
      // One that reached its last day still counts; one that was stopped does not, but the athlete may be enrolled again
      const running = enrollments.filter((e) => !e.endedOn || e.endedOn > session.sessionDate);
      const covering = (date: string) => running.find((e) => e.startDate <= date && date < (e.endedOn ?? e.endDate));
      const enrollment = running.find((e) => e.id === enrollmentId) ?? covering(source.sessionDate) ?? covering(session.sessionDate);
      if (!enrollment) throw new SessionRuleError(409, "Not enrolled in the program on that date.");
      const booking = await bookAthlete(tx, {
        sessionId: session.id, athleteId, actor: { type: "coach", id: actorId }, enrollmentId: enrollment.id, accept: ["over_capacity", "wrong_level", "paused", "no_parent_email"], // the plan names them
      });
      bookings.push(booking);
      placed.push({ name, warnings: booking.overrides });
    } catch (error) {
      if (!(error instanceof SessionRuleError)) throw error; // the rules refuse before they write anything
      notPlaced.push({ name, reason: error.message });
    }
  }
  await queueFamilyEmails(tx, "booked", organizationId, bookings);
  return { placed, notPlaced };
});

/**
 * G14. The dates that exist from that week on move to the new time and keep their bookings, so a date someone cancelled
 * or was removed from stays that way, and the cancel links in earlier emails still work. Every athlete keeps the same weeks: the last date
 * can move past the end of an enrollment by a few days. A date the coach moved alone stays. A change replaces the ones
 * planned for later weeks.
 */
export const changeWeeklyTime = (programId: string, weeklyTimeId: string, actorId: string, { planId, fromWeek, weeklyTime }: WeeklyTimeChangeInput): Promise<WeeklyTimeChangePlan> =>
  confirmed(planId, [programId, weeklyTimeId, fromWeek, weeklyTime], async (tx) => {
    const { organizationId, levels } = await lockProgram(tx, programId);
    const times = await weeklyTimesOf(tx, [programId]);
    const picked = times.find((t) => t.id === weeklyTimeId);
    if (!picked) throw notFound();
    const group = times.filter((t) => t.groupId === picked.groupId);
    const open = group.find((t) => !t.endsOn);
    if (!open) throw new SessionRuleError(409, "This weekly time was ended.");
    const [everUsed] = await tx.select({ id: trainingSessions.id }).from(trainingSessions).where(eq(trainingSessions.programId, programId)).limit(1);
    const [everEnrolled] = await tx.select({ id: programEnrollments.id }).from(programEnrollments).where(eq(programEnrollments.programId, programId)).limit(1);
    if (!everUsed && !everEnrolled) throw new SessionRuleError(409, "Nobody was enrolled yet. Edit the program to change its weekly times.");
    const timeZone = await organizationTimeZone(tx, organizationId);
    const week = mondayOf(fromWeek);
    if (week < mondayOf(todayIn(timeZone))) throw new SessionRuleError(400, "Choose this week or a later one.");

    if (weeklyTime) {
      if (weeklyTime.locationId !== open.location.id) await requireUsableLocation(tx, organizationId, weeklyTime.locationId);
      const same = weeklyTime.dayOfWeek === open.dayOfWeek && weeklyTime.startTime === open.startTime && weeklyTime.endTime === open.endTime && weeklyTime.locationId === open.location.id && weeklyTime.spots === open.spots;
      if (same && (!open.startsOn || open.startsOn <= week)) throw new SessionRuleError(400, "This is the time it already has.");
      if (times.some((t) => t.groupId !== picked.groupId && (!t.endsOn || (t.endsOn > week && t.endsOn !== t.startsOn)) && timesOverlap(t, weeklyTime))) {
        throw new SessionRuleError(409, "This overlaps another weekly time of the program.");
      }
      if (`${dateInWeek(weeklyTime.dayOfWeek, week)} ${weeklyTime.startTime}` <= new Date().toLocaleString("sv-SE", { timeZone })) {
        throw new SessionRuleError(409, "The new time is already over in that week. Choose a later week.");
      }
    }

    const ids = group.map((t) => t.id);
    const sessions = await tx.select().from(trainingSessions).where(and(inArray(trainingSessions.seriesId, ids), gte(trainingSessions.seriesWeek, week)))
      .orderBy(trainingSessions.id).for("no key update");
    const live = sessions.filter((s) => s.status !== "cancelled");
    if (live.some((s) => s.startsAt <= new Date())) throw new SessionRuleError(409, "A date of this weekly time has already started in that week or later. Choose a later week.");
    await lockAthletesOf(tx, organizationId, ids, live.map((s) => s.id));
    const booked = await activeBookings(tx, inArray(sessionBookings.sessionId, live.map((s) => s.id)));
    if (booked.some((b) => b.checkedInAt) || live.some((s) => s.attendanceDoneAt)) throw new SessionRuleError(409, "Attendance was already taken for one of these dates. Choose a later week.");

    const [created] = weeklyTime
      ? await tx.insert(sessionSeries).values({ ...weeklyTime, organizationId, programId, startsOn: week, replacesSeriesId: open.id }).returning() : [];
    await tx.update(sessionSeries).set({ endsOn: sql`GREATEST(${sessionSeries.startsOn}, ${week}::date)`, updatedAt: new Date() })
      .where(and(inArray(sessionSeries.id, ids), or(isNull(sessionSeries.endsOn), gt(sessionSeries.endsOn, week))));
    await moveSpots(tx, ids, week, created?.id);
    await record(tx, {
      organizationId, entityType: "weekly_time", entityId: created?.id ?? open.id, action: created ? "changed" : "ended",
      earlierValues: { weeklyTimeId: open.id, dayOfWeek: open.dayOfWeek, startTime: open.startTime, endTime: open.endTime, locationId: open.location.id, spots: open.spots },
      newValues: { ...weeklyTime, fromWeek: week }, actorId,
    });

    const dates: WeeklyTimeChangePlan["dates"] = [];
    const stays: string[] = [];
    const moved: SessionRow[] = [];
    const ended: BookingRow[] = [];
    const urgent = new Set<string>();
    const byId = new Map(group.map((t) => [t.id, t]));
    for (const s of sessions) {
      if (!created) {
        if (s.status === "cancelled") continue;
        ended.push(...await cancelLocked(tx, s, actorId));
        dates.push({ from: s.sessionDate, to: null });
        if (startsWithin12Hours(s.startsAt)) booked.filter((b) => b.sessionId === s.id).forEach((b) => urgent.add(b.id));
        continue;
      }
      const old = byId.get(s.seriesId!)!;
      const usual = s.sessionDate === dateInWeek(old.dayOfWeek, s.seriesWeek!) && hhmm(s.startTime) === old.startTime && hhmm(s.endTime) === old.endTime && s.locationId === old.location.id;
      const change = s.status === "cancelled" || !usual ? { earlierValues: {}, newValues: {} } : changes({ ...s, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime) }, {
        sessionDate: dateInWeek(created.dayOfWeek, s.seriesWeek!), startTime: weeklyTime!.startTime, endTime: weeklyTime!.endTime, locationId: created.locationId, timeZone,
        spots: s.spots === old.spots ? created.spots : s.spots,
      });
      const [after] = await tx.update(trainingSessions)
        .set({ ...change.newValues, seriesId: created.id, updatedAt: new Date(Math.max(Date.now(), s.updatedAt.getTime() + 1)) }).where(eq(trainingSessions.id, s.id)).returning();
      if (s.status === "cancelled") continue;
      if (!usual) { stays.push(s.sessionDate); continue; }
      dates.push({ from: s.sessionDate, to: after.sessionDate });
      if (Object.keys(change.newValues).length === 0) continue;
      refuseBadTimes(after);
      await record(tx, { organizationId, entityType: "session", entityId: s.id, sessionId: s.id, action: "edited", ...change, actorId });
      if (after.startsAt.getTime() === s.startsAt.getTime() && after.endsAt.getTime() === s.endsAt.getTime() && after.locationId === s.locationId) continue; // only the spots: no email (M7)
      moved.push(after);
      if (startsWithin12Hours(s.startsAt) || startsWithin12Hours(after.startsAt)) booked.filter((b) => b.sessionId === s.id).forEach((b) => urgent.add(b.id));
    }

    // B2: a new date can be on the other side of a birthday
    const wrong = booked.flatMap((b) => {
      const from = sessions.find((s) => s.id === b.sessionId)!;
      const to = moved.find((s) => s.id === b.sessionId);
      return to && losesLevel(b, { sessionDate: from.sessionDate, levels }, { sessionDate: to.sessionDate, levels }) ? [{ bookingId: b.bookingId, name: b.name, sessionDate: to.sessionDate }] : [];
    });
    if (wrong.length > 0) ended.push(...await endBookings(tx, inArray(sessionBookings.id, wrong.map((w) => w.bookingId)), "times_changed", { type: "coach", id: actorId }));

    if (!created) await queueFamilyEmails(tx, "cancelled", organizationId, ended, { isUrgent: (b) => urgent.has(b.athleteId) });
    else if (moved.length > 0) {
      const affected = [...new Set(booked.filter((b) => moved.some((s) => s.id === b.sessionId)).map((b) => b.id))];
      await queueNewDates(tx, organizationId, programId, affected, ended, urgent);
    }
    return {
      dates: dates.sort((a, b) => a.from.localeCompare(b.from)), stays: stays.sort(), athletes: new Set(booked.map((b) => b.id)).size,
      notMoved: wrong.map(({ name, sessionDate }) => ({ name, sessionDate })).sort((a, b) => `${a.sessionDate} ${a.name}`.localeCompare(`${b.sessionDate} ${b.name}`)),
    };
  });

/** Everyone with a place in these weekly times or a booking on these sessions. Waits for someone who is leaving, whose rows the caller then sees as ended. */
async function lockAthletesOf(tx: Transaction, organizationId: string, weeklyTimeIds: string[], sessionIds: string[]) {
  await tx.select({ id: users.id }).from(users).innerJoin(userOrganizations, and(eq(userOrganizations.userId, users.id), eq(userOrganizations.organizationId, organizationId)))
    .where(or(
      inArray(users.id, tx.select({ id: sessionStandingSpots.athleteId }).from(sessionStandingSpots).where(inArray(sessionStandingSpots.seriesId, weeklyTimeIds))),
      inArray(users.id, tx.select({ id: sessionBookings.athleteId }).from(sessionBookings).where(and(inArray(sessionBookings.sessionId, sessionIds), eq(sessionBookings.status, "active")))),
    )).orderBy(users.id).for("share", { of: [users, userOrganizations] });
}

/** Places in the old weekly times stop at that week; those of enrollments that go on continue in the new one */
async function moveSpots(tx: Transaction, weeklyTimeIds: string[], week: string, newId: string | undefined) {
  const inOld = inArray(sessionStandingSpots.seriesId, weeklyTimeIds);
  const spots = (await tx.select({ spot: sessionStandingSpots }).from(sessionStandingSpots).innerJoin(programEnrollments, eq(programEnrollments.id, sessionStandingSpots.enrollmentId))
    .where(and(inOld, sql`${lastDay} > ${week}::date`, sql`COALESCE(${sessionStandingSpots.toDate}, 'infinity') > GREATEST(${sessionStandingSpots.fromDate}, ${week}::date)`))).map((r) => r.spot);
  await closeSpots(tx, inOld, week);
  if (newId && spots.length > 0) {
    await tx.insert(sessionStandingSpots).values(spots.map(({ organizationId, enrollmentId, athleteId, fromDate, toDate }) => ({
      organizationId, enrollmentId, athleteId, seriesId: newId, fromDate: fromDate > week ? fromDate : week, toDate,
    })));
  }
}
