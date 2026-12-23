/**
 * Programs: weekly times and enrollments (AM-FEAT-038, requirements G1-G7 and G11-G13).
 *
 * The caller's access is checked by the routes. A program date is a training session, created when the first athlete
 * needs it and keyed by weekly time and week, so a moved or cancelled date is never created again.
 *
 * Lock order: the program, then its sessions by id, then the athlete, then the bookings (session-changes.ts). The program
 * lock makes enrollments in one program take turns, so no date is created twice.
 */

import crypto from "crypto";
import { and, asc, count, eq, exists, gt, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  programEnrollments, sessionBookings, sessionLocations, sessionSeries, sessionStandingSpots, trainingPrograms, trainingSessions, users,
} from "@shared/schema";
import { bookingBlock, hasParentEmail, type BookingOverride } from "@shared/session-bookings";
import { isAdultOn, todayIn } from "@shared/session-athletes";
import { addDays, mondayOf } from "@shared/training-sessions";
import {
  weeklyDates, type EnrollmentCreateInput, type EnrollmentPlan, type EnrollmentPreviewInput, type PlannedDate, type ProgramCreateInput, type ProgramDetail,
  type ProgramUpdateInput, type ProgramView, type WeeklyTimeView,
} from "@shared/training-programs";
import { waiversOnFile } from "./session-athlete-service";
import { adoptBookings, bookAthlete, COACH_BLOCKED, lockMember } from "./session-booking-service";
import { notFound, record, SessionRuleError, type Transaction } from "./session-changes";
import { queueFamilyEmails } from "./session-email-service";
import { changes, hhmm, locationView, organizationTimeZone, refuseBadTimes, requireUsableLocation } from "./training-session-service";

type ProgramRow = typeof trainingPrograms.$inferSelect;

/** The first day the athlete no longer attends */
const lastDay = sql<string>`COALESCE(${programEnrollments.endedOn}, ${programEnrollments.endDate})`;

/** The organization a program belongs to */
export async function programOrganizationId(id: string): Promise<string | undefined> {
  return (await db.select({ organizationId: trainingPrograms.organizationId }).from(trainingPrograms).where(eq(trainingPrograms.id, id)))[0]?.organizationId;
}

/** Not FOR UPDATE, for the same reason as lockSession */
async function lockProgram(tx: Transaction, id: string): Promise<ProgramRow> {
  const [row] = await tx.select().from(trainingPrograms).where(eq(trainingPrograms.id, id)).for("no key update");
  if (!row) throw notFound();
  return row;
}

const weeklyTimesOf = async (executor: Transaction | typeof db, programIds: string[]) =>
  (await executor.select({ series: sessionSeries, location: sessionLocations }).from(sessionSeries)
    .innerJoin(sessionLocations, eq(sessionLocations.id, sessionSeries.locationId))
    .where(inArray(sessionSeries.programId, programIds)).orderBy(asc(sessionSeries.dayOfWeek), asc(sessionSeries.startTime), asc(sessionSeries.id)))
    .map(({ series: s, location }) => ({
      programId: s.programId, id: s.id, dayOfWeek: s.dayOfWeek, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime), location: locationView(location), spots: s.spots,
    }));

/** Its dates count too: they stay when the enrolled athlete's account is erased */
const wasEverEnrolled = or(
  exists(db.select({ id: programEnrollments.id }).from(programEnrollments).where(eq(programEnrollments.programId, trainingPrograms.id))),
  exists(db.select({ id: trainingSessions.id }).from(trainingSessions).where(eq(trainingSessions.programId, trainingPrograms.id))),
)!;

async function selectViews(executor: Transaction | typeof db, organizationId: string, id?: string): Promise<ProgramView[]> {
  const timeZone = await organizationTimeZone(executor, organizationId);
  const rows = await executor.select({ program: trainingPrograms, everEnrolled: sql<boolean>`${wasEverEnrolled}` }).from(trainingPrograms)
    .where(and(eq(trainingPrograms.organizationId, organizationId), id ? eq(trainingPrograms.id, id) : undefined))
    .orderBy(asc(trainingPrograms.name), asc(trainingPrograms.id));
  const ids = rows.map((r) => r.program.id);
  const weeklyTimes = await weeklyTimesOf(executor, ids);
  const enrolled = new Map((await executor.select({ id: programEnrollments.programId, count: count() }).from(programEnrollments)
    .where(and(inArray(programEnrollments.programId, ids), sql`${lastDay} > GREATEST(${programEnrollments.startDate}, ${todayIn(timeZone)}::date)`))
    .groupBy(programEnrollments.programId)).map((r) => [r.id, r.count]));
  return rows.map(({ program: p, everEnrolled }) => ({
    id: p.id, organizationId, name: p.name, weeks: p.weeks, ageGroup: p.ageGroup, shownPublicly: p.shownPublicly, status: p.status, timeZone,
    weeklyTimes: weeklyTimes.filter((t) => t.programId === p.id).map(({ programId: _, ...t }): WeeklyTimeView => t),
    enrolledCount: enrolled.get(p.id) ?? 0, everEnrolled, updatedAt: p.updatedAt.toISOString(),
  }));
}

export const listPrograms = (organizationId: string): Promise<ProgramView[]> => selectViews(db, organizationId);

async function getView(id: string): Promise<ProgramView> {
  const organizationId = await programOrganizationId(id);
  const [view] = organizationId ? await selectViews(db, organizationId, id) : [];
  if (!view) throw notFound();
  return view;
}

/** With everyone who is or was enrolled (G11); the current ones first */
export async function getProgram(id: string): Promise<ProgramDetail> {
  const program = await getView(id);
  const today = todayIn(program.timeZone);
  const rows = await db.select({ enrollment: programEnrollments, name: users.fullName }).from(programEnrollments)
    .innerJoin(users, eq(users.id, programEnrollments.athleteId)).where(eq(programEnrollments.programId, id))
    .orderBy(asc(users.fullName), asc(programEnrollments.startDate));
  const spots = await db.select({ enrollmentId: sessionStandingSpots.enrollmentId, seriesId: sessionStandingSpots.seriesId })
    .from(sessionStandingSpots).where(inArray(sessionStandingSpots.enrollmentId, rows.map((r) => r.enrollment.id)));
  const enrollments = rows.map(({ enrollment: e, name }) => {
    const end = e.endedOn ?? e.endDate;
    return {
      id: e.id, athleteId: e.athleteId, name, weeklyTimeIds: [...new Set(spots.filter((s) => s.enrollmentId === e.id).map((s) => s.seriesId))],
      startDate: e.startDate, endDate: e.endDate, endedOn: e.endedOn, endReason: e.endReason, current: end > today && end > e.startDate,
    };
  });
  return { ...program, enrollments: [...enrollments.filter((e) => e.current), ...enrollments.filter((e) => !e.current)] };
}

async function addWeeklyTimes(tx: Transaction, organizationId: string, programId: string, weeklyTimes: ProgramCreateInput["weeklyTimes"]) {
  for (const { locationId } of weeklyTimes) await requireUsableLocation(tx, organizationId, locationId);
  await tx.insert(sessionSeries).values(weeklyTimes.map((t) => ({ ...t, organizationId, programId })));
}

export async function createProgram(organizationId: string, actorId: string, { publish, weeklyTimes, ...input }: ProgramCreateInput): Promise<ProgramView> {
  const id = await db.transaction(async (tx) => {
    const next = { ...input, status: publish ? "published" as const : "draft" as const };
    const [row] = await tx.insert(trainingPrograms).values({ ...next, organizationId, createdBy: actorId }).returning();
    await addWeeklyTimes(tx, organizationId, row.id, weeklyTimes);
    await record(tx, { organizationId, entityType: "program", entityId: row.id, action: "created", newValues: { ...next, weeklyTimes }, actorId });
    return row.id;
  });
  return getView(id);
}

/** The dates to come follow the program's name and public mark, except a name the coach changed for one date */
async function updateUpcomingDates(tx: Transaction, before: ProgramRow, after: ProgramRow, actorId: string) {
  const upcoming = await tx.select().from(trainingSessions)
    .where(and(eq(trainingSessions.programId, after.id), eq(trainingSessions.status, "published"), gt(trainingSessions.endsAt, new Date())))
    .orderBy(trainingSessions.id).for("no key update");
  for (const session of upcoming) {
    const change = changes(session, {
      name: session.name === before.name ? after.name : session.name,
      hidden: after.shownPublicly === before.shownPublicly ? session.hidden : !after.shownPublicly,
    });
    if (Object.keys(change.newValues).length === 0) continue;
    await tx.update(trainingSessions).set({ ...change.newValues, updatedAt: new Date(Math.max(Date.now(), session.updatedAt.getTime() + 1)) }).where(eq(trainingSessions.id, session.id));
    await record(tx, { organizationId: after.organizationId, entityType: "session", entityId: session.id, sessionId: session.id, action: "edited", ...change, actorId });
  }
}

/** After the first enrollment only the name and the public mark can change (M9); a weekly time changes from a chosen week (G14) */
export async function updateProgram(id: string, actorId: string, { publish, updatedAt, weeklyTimes, ...input }: ProgramUpdateInput): Promise<ProgramView> {
  await db.transaction(async (tx) => {
    const before = await lockProgram(tx, id);
    if (before.updatedAt.getTime() !== Date.parse(updatedAt)) {
      throw new SessionRuleError(409, "Someone else changed this program. Reload the page to see their changes, then make yours again.", "stale");
    }
    const [view] = await selectViews(tx, before.organizationId, id);
    const asText = (times: ProgramCreateInput["weeklyTimes"]) => times.map((t) => [t.dayOfWeek, t.startTime, t.endTime, t.locationId, t.spots].join(" ")).sort().join("\n");
    const oldTimes = view.weeklyTimes.map(({ id: _, location, ...t }) => ({ ...t, locationId: location.id }));
    const newTimes = asText(oldTimes) !== asText(weeklyTimes);
    if (view.everEnrolled && (newTimes || input.weeks !== before.weeks || input.ageGroup !== before.ageGroup)) {
      throw new SessionRuleError(409, "An athlete was enrolled, so the length, youth or adult and the weekly times cannot change.");
    }
    if (newTimes) {
      await tx.delete(sessionSeries).where(eq(sessionSeries.programId, id));
      await addWeeklyTimes(tx, before.organizationId, id, weeklyTimes);
    }
    const next = { ...input, status: publish && before.status === "draft" ? "published" as const : before.status };
    const [after] = await tx.update(trainingPrograms).set({ ...next, updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)) })
      .where(eq(trainingPrograms.id, id)).returning();
    const { earlierValues, newValues } = changes(before, next);
    await record(tx, {
      organizationId: before.organizationId, entityType: "program", entityId: id, action: after.status === before.status ? "edited" : "published",
      earlierValues: { ...earlierValues, ...(newTimes && { weeklyTimes: oldTimes }) }, newValues: { ...newValues, ...(newTimes && { weeklyTimes }) }, actorId,
    });
    await updateUpcomingDates(tx, before, after, actorId);
  });
  return getView(id);
}

/** Takes no new athletes; those enrolled keep their dates (M6) */
export async function retireProgram(id: string, actorId: string): Promise<ProgramView> {
  await db.transaction(async (tx) => {
    const { organizationId, status } = await lockProgram(tx, id);
    if (status !== "published") throw new SessionRuleError(409, status === "draft" ? "This program is a draft. Delete it instead." : "This program is already retired.");
    await tx.update(trainingPrograms).set({ status: "retired", updatedAt: new Date() }).where(eq(trainingPrograms.id, id));
    await record(tx, { organizationId, entityType: "program", entityId: id, action: "retired", earlierValues: { status }, newValues: { status: "retired" }, actorId });
  });
  return getView(id);
}

/** Only a program nobody was ever enrolled in (M6) */
export async function deleteProgram(id: string, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await lockProgram(tx, id);
    const [{ everEnrolled }] = await tx.select({ everEnrolled: sql<boolean>`${wasEverEnrolled}` }).from(trainingPrograms).where(eq(trainingPrograms.id, id));
    if (everEnrolled) throw new SessionRuleError(409, "An athlete was enrolled in this program, so it cannot be deleted. Retire it instead.");
    await tx.delete(trainingPrograms).where(eq(trainingPrograms.id, id)); // the weekly times go with it
    await record(tx, { organizationId: before.organizationId, entityType: "program", entityId: id, action: "deleted", earlierValues: before, actorId });
  });
}

// Enrollment

const dateKey = (weeklyTimeId: string, week: string) => `${weeklyTimeId}:${week}`;
const dateText = (date: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(date));
const overlaps = (startDate: string, endDate: string) =>
  sql`daterange(${programEnrollments.startDate}, ${lastDay}) && daterange(${startDate}::date, ${endDate}::date)`;

/**
 * What enrolling would do now, or a SessionRuleError when it is not possible at all. Holds every row the answer depends
 * on, so when the coach confirms the same plan it is still true. Writes nothing.
 */
async function planEnrollment(tx: Transaction, programId: string, { athleteId, startDate, weeklyTimeIds }: EnrollmentPreviewInput) {
  const program = await lockProgram(tx, programId);
  const { organizationId, ageGroup } = program;
  if (program.status !== "published") {
    throw new SessionRuleError(409, program.status === "draft" ? "Publish the program before you add athletes." : "This program is retired, so it takes no new athletes.");
  }
  const timeZone = await organizationTimeZone(tx, organizationId);
  const weeklyTimes = await weeklyTimesOf(tx, [programId]);
  if (!weeklyTimeIds.every((id) => weeklyTimes.some((t) => t.id === id))) throw new SessionRuleError(400, "The weekly times of this program have changed. Reload the page.");
  const endDate = addDays(startDate, 7 * program.weeks);

  // By date for the moved ones, by week so that a date moved out of the period is not created again
  const existing = await tx.select({ session: trainingSessions, location: sessionLocations.publicArea }).from(trainingSessions)
    .innerJoin(sessionLocations, eq(sessionLocations.id, trainingSessions.locationId))
    .where(and(inArray(trainingSessions.seriesId, weeklyTimes.map((t) => t.id)), or(
      and(gte(trainingSessions.sessionDate, startDate), lt(trainingSessions.sessionDate, endDate)),
      and(gte(trainingSessions.seriesWeek, mondayOf(startDate)), lt(trainingSessions.seriesWeek, endDate)),
    )))
    .orderBy(trainingSessions.id).for("no key update", { of: trainingSessions });
  const sessionIds = new Map(existing.map(({ session: s }) => [dateKey(s.seriesId!, s.seriesWeek!), s.id]));
  const inPeriod = (date: string) => date >= startDate && date < endDate;
  const movedAway = new Map(existing.filter(({ session: s }) => !inPeriod(s.sessionDate)).map(({ session: s }) => [dateKey(s.seriesId!, s.seriesWeek!), s]));

  const athlete = await lockMember(tx, organizationId, athleteId);
  const never = bookingBlock(athlete, { sessionDate: startDate, ageGroup });
  if (never && never !== "wrong_age_group") throw new SessionRuleError(409, COACH_BLOCKED[never], never);

  const [overlap] = await tx.select().from(programEnrollments)
    .where(and(eq(programEnrollments.programId, programId), eq(programEnrollments.athleteId, athleteId), overlaps(startDate, endDate))).limit(1);
  if (overlap) {
    throw new SessionRuleError(409, `The athlete is already enrolled in this program from ${dateText(overlap.startDate)} until ${dateText(addDays(overlap.endedOn ?? overlap.endDate, -1))}. Choose a start date after that.`, "overlap");
  }
  const others = await tx.selectDistinct({ name: trainingPrograms.name }).from(programEnrollments).innerJoin(trainingPrograms, eq(trainingPrograms.id, programEnrollments.programId))
    .where(and(eq(programEnrollments.organizationId, organizationId), eq(programEnrollments.athleteId, athleteId), sql`${programEnrollments.programId} <> ${programId}`, overlaps(startDate, endDate)))
    .orderBy(asc(trainingPrograms.name));

  const booked = await tx.select({ sessionId: sessionBookings.sessionId, athleteId: sessionBookings.athleteId }).from(sessionBookings)
    .where(and(inArray(sessionBookings.sessionId, [...sessionIds.values()]), eq(sessionBookings.status, "active")));
  const now = new Date();
  const localNow = now.toLocaleString("sv-SE", { timeZone }); // YYYY-MM-DD HH:MM:SS
  const wrongGroup = (sessionDate: string) => bookingBlock(athlete, { sessionDate, ageGroup }) !== null;

  const movedStatus = (s?: { status: string; sessionDate: string }) =>
    s && (s.status === "cancelled" ? { status: "cancelled" as const } : { status: "moved" as const, movedTo: s.sessionDate });

  const all: Array<PlannedDate & { week: string }> = [
    ...existing.filter(({ session: s }) => inPeriod(s.sessionDate)).map(({ session: s, location }) => {
      const here = booked.filter((b) => b.sessionId === s.id);
      return {
        key: dateKey(s.seriesId!, s.seriesWeek!), weeklyTimeId: s.seriesId!, week: s.seriesWeek!, sessionDate: s.sessionDate, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime), location,
        status: s.status === "cancelled" ? "cancelled" as const : s.startsAt <= now ? "past" as const : here.some((b) => b.athleteId === athleteId) ? "already_booked" as const
          : wrongGroup(s.sessionDate) ? "wrong_age_group" as const : here.length >= s.spots ? "full" as const : "book" as const,
      };
    }),
    ...weeklyTimes.flatMap((t) => weeklyDates(t.dayOfWeek, startDate, program.weeks).filter(({ week }) => !sessionIds.has(dateKey(t.id, week)) || movedAway.has(dateKey(t.id, week))).map(({ week, sessionDate }) => ({
      key: dateKey(t.id, week), weeklyTimeId: t.id, week, sessionDate, startTime: t.startTime, endTime: t.endTime, location: t.location.publicArea,
      ...movedStatus(movedAway.get(dateKey(t.id, week))) ?? { status: `${sessionDate} ${t.startTime}` <= localNow ? "past" as const : wrongGroup(sessionDate) ? "wrong_age_group" as const : "book" as const },
    }))),
  ].sort((a, b) => `${a.sessionDate} ${a.startTime} ${a.key}`.localeCompare(`${b.sessionDate} ${b.startTime} ${b.key}`));

  const chosen = all.filter((d) => weeklyTimeIds.includes(d.weeklyTimeId));
  if (chosen.every((d) => d.status === "wrong_age_group")) throw new SessionRuleError(409, "This program is for a different age group than the athlete is in on these dates.", "wrong_age_group");
  if (!chosen.some((d) => ["book", "full", "already_booked"].includes(d.status))) {
    throw new SessionRuleError(409, "No date in this period can be booked: each one is past, cancelled, moved or for the other age group. Choose a later start date.", "no_dates");
  }
  const content = {
    endDate,
    dates: chosen.map(({ week, ...date }) => ({
      ...date,
      alternatives: date.status !== "full" ? [] : all.filter((d) => d.week === week && d.status === "book" && !weeklyTimeIds.includes(d.weeklyTimeId)).map(({ week: _, ...d }) => d),
    })),
    warnings: [
      ...(athlete.pausedAt ? ["paused" as const] : []),
      ...(!isAdultOn(athlete, todayIn(timeZone)) && !hasParentEmail(athlete) ? ["no_parent_email" as const] : []),
    ],
    otherPrograms: others.map((p) => p.name),
    missingWaiver: !(await waiversOnFile(tx, organizationId, [athlete])).has(athlete.id),
  };
  const planId = crypto.createHash("sha256").update(JSON.stringify([programId, athleteId, startDate, [...weeklyTimeIds].sort(), content])).digest("hex");
  const plan: EnrollmentPlan = { planId, ...content };
  return { program, plan, weeklyTimes, timeZone, sessionIds, all };
}

export const previewEnrollment = (programId: string, input: EnrollmentPreviewInput): Promise<EnrollmentPlan> =>
  db.transaction(async (tx) => (await planEnrollment(tx, programId, input)).plan);

/**
 * Books every date of the plan the coach saw, or writes nothing (G3, G4). The family gets one email with the dates (G6).
 * The athlete's lock does not cover a pause: one saved after the plan was checked stops the booking with
 * needs_confirmation, and the second try answers with the new plan.
 */
export const enrollAthlete = (programId: string, actorId: string, input: EnrollmentCreateInput): Promise<string> =>
  saveEnrollment(programId, actorId, input).catch((error) => {
    if (error instanceof SessionRuleError && error.code === "needs_confirmation") return saveEnrollment(programId, actorId, input);
    throw error;
  });

async function saveEnrollment(programId: string, actorId: string, { planId, fullDates, ...input }: EnrollmentCreateInput): Promise<string> {
  return db.transaction(async (tx) => {
    const { program, plan, weeklyTimes, timeZone, sessionIds, all } = await planEnrollment(tx, programId, input);
    if (plan.planId !== planId) throw new SessionRuleError(409, "Something changed since you saw this list. Nothing was saved. Check the new list.", "plan_changed", { plan });

    const toBook = new Map<string, { over: boolean }>();
    for (const date of plan.dates) {
      if (date.status === "book") toBook.set(date.key, { over: false });
      if (date.status !== "full") continue;
      const answer = fullDates[date.key];
      if (!answer) throw new SessionRuleError(409, "Choose what to do with each full date.", "unresolved");
      if (answer === "add") toBook.set(date.key, { over: true });
      else if (answer !== "skip") {
        const other = date.alternatives.find((d) => d.weeklyTimeId === answer);
        if (!other || toBook.has(other.key)) throw new SessionRuleError(400, "That other time is not free for this date. Choose again.");
        toBook.set(other.key, { over: false });
      }
    }
    const adopted = plan.dates.filter((d) => d.status === "already_booked").map((d) => sessionIds.get(d.key)!);
    if (toBook.size + adopted.length === 0) throw new SessionRuleError(409, "Every date is skipped, so there is nothing to book.", "no_dates");

    const { organizationId } = program;
    const { athleteId, startDate } = input;
    const overrides: BookingOverride[] = [...plan.warnings, ...([...toBook.values()].some((d) => d.over) ? ["over_capacity" as const] : [])];
    const values = { programId, startDate, endDate: plan.endDate, overrides };
    const [enrollment] = await tx.insert(programEnrollments).values({ ...values, organizationId, athleteId, enrolledBy: actorId }).returning();
    const weeklyTimeIds = [...new Set(input.weeklyTimeIds)];
    await record(tx, {
      organizationId, entityType: "enrollment", entityId: enrollment.id, athleteId, action: "enrolled",
      newValues: { ...values, weeklyTimeIds, notBooked: plan.dates.filter((d) => !toBook.has(d.key) && d.status !== "already_booked").map((d) => d.sessionDate) }, actorId,
    });

    // An earlier enrollment may have an open place in the same weekly time: its end, said as a date, means the same (G13)
    await tx.update(sessionStandingSpots)
      .set({ toDate: sql`GREATEST(${sessionStandingSpots.fromDate}, (SELECT COALESCE(e.ended_on, e.end_date) FROM program_enrollments e WHERE e.id = ${sessionStandingSpots.enrollmentId}))`, updatedAt: new Date() })
      .where(and(eq(sessionStandingSpots.athleteId, athleteId), inArray(sessionStandingSpots.seriesId, weeklyTimeIds), isNull(sessionStandingSpots.toDate)));
    await tx.insert(sessionStandingSpots).values(weeklyTimeIds.map((seriesId) => ({ organizationId, enrollmentId: enrollment.id, seriesId, athleteId, fromDate: startDate })));

    const missing = all.filter((d) => toBook.has(d.key) && !sessionIds.has(d.key));
    if (missing.length > 0) {
      const created = await tx.insert(trainingSessions).values(missing.map((d) => {
        const { location, spots } = weeklyTimes.find((t) => t.id === d.weeklyTimeId)!;
        return {
          organizationId, name: program.name, ageGroup: program.ageGroup, locationId: location.id, sessionDate: d.sessionDate, startTime: d.startTime, endTime: d.endTime, timeZone, spots,
          bookingMode: "coach_assigned" as const, hidden: !program.shownPublicly, status: "published" as const, programId, seriesId: d.weeklyTimeId, seriesWeek: d.week, createdBy: actorId,
        };
      })).returning();
      created.forEach(refuseBadTimes);
      for (const s of created) sessionIds.set(dateKey(s.seriesId!, s.seriesWeek!), s.id);
      await record(tx, created.map((s) => ({
        organizationId, entityType: "session" as const, entityId: s.id, sessionId: s.id, action: "created",
        newValues: { programId, seriesId: s.seriesId, sessionDate: s.sessionDate, timeZone, status: s.status }, actorId,
      })));
    }

    const bookings = await adoptBookings(tx, adopted, athleteId, enrollment.id, actorId);
    for (const [key, { over }] of toBook) {
      bookings.push(await bookAthlete(tx, {
        sessionId: sessionIds.get(key)!, athleteId, actor: { type: "coach", id: actorId }, enrollmentId: enrollment.id, accept: [...plan.warnings, ...(over ? ["over_capacity" as const] : [])],
      }));
    }
    await queueFamilyEmails(tx, "enrolled", organizationId, bookings);
    return enrollment.id;
  });
}
