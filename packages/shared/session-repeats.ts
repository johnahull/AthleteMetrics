import { z } from "zod";
import { weeklyDates, weeklyTimesSchema, type WeeklyTimeInput } from "./training-programs";
import { addDays, checkRules, mondayOf, sessionDateSchema, sessionFields, sessionUpdateSchema, SESSION_CANCEL_NOTE_MAX } from "./training-sessions";
import { optionalText } from "./session-settings";

/**
 * Repeating sessions (AM-FEAT-038, S4 and M3): several weekly times, every N weeks, and changes to the linked dates. The
 * same schemas validate the web form and the API. No rule is stored: the coach chooses among the dates that
 * repeatDates gives, and exactly those are created.
 */

export const REPEAT_DATES_MAX = 200;
export const REPEAT_EVERY_WEEKS_MAX = 12;

const { name, focus, ageGroup, bookingMode, hidden, sessionDate, startTime, endTime, locationId, spots } = sessionFields;
const shared = { name, focus, ageGroup, bookingMode, hidden };

const pattern = {
  weeklyTimes: weeklyTimesSchema,
  /** The first day a session can be on. Every N weeks counts from its week. */
  startsOn: sessionDateSchema,
  everyWeeks: z.number("Enter the number of weeks").int("Enter a whole number").min(1, "At least 1 week").max(REPEAT_EVERY_WEEKS_MAX),
  ends: z.enum(["count", "until"]),
  count: z.number("Enter the number of sessions").int("Enter a whole number").min(1, "At least 1 session").max(REPEAT_DATES_MAX).optional(),
  until: z.union([sessionDateSchema, z.literal("")], "Choose a date").optional(),
};
type PatternRules = { ends: "count" | "until"; count?: number; until?: string; startsOn: string };
function checkEnd(v: PatternRules, ctx: z.RefinementCtx) {
  if (v.ends === "count" && v.count === undefined) ctx.addIssue({ code: "custom", path: ["count"], message: "Enter the number of sessions" });
  if (v.ends === "until" && (!v.until || v.until < v.startsOn)) ctx.addIssue({ code: "custom", path: ["until"], message: v.until ? "The last day must be on or after the first day" : "Choose a date" });
}
/** Unknown keys are left out: the form also holds the fields of a single session */
export const repeatPatternSchema = z.object(pattern).superRefine(checkEnd);
export const repeatFormSchema = z.object({ ...shared, ...pattern }).superRefine((v, ctx) => { checkEnd(v, ctx); checkRules(v, ctx); });

/** slot: which weekly time it is */
const repeatDate = z.object({ slot: z.number().int().min(0).max(13), sessionDate, startTime, endTime, locationId, spots }).strict().superRefine(checkRules);
export const overlapOnDay = (a: DayTimes, b: DayTimes) => a.sessionDate === b.sessionDate && a.startTime < b.endTime && b.startTime < a.endTime;
type DayTimes = { sessionDate: string; startTime: string; endTime: string };
const dates = z.array(repeatDate).min(1, "Choose at least one date").max(REPEAT_DATES_MAX, `Choose at most ${REPEAT_DATES_MAX} dates`).superRefine((list, ctx) => {
  list.forEach((d, i) => {
    if (list.slice(0, i).some((o) => overlapOnDay(o, d))) ctx.addIssue({ code: "custom", path: [i, "startTime"], message: `Two of the sessions on ${d.sessionDate} overlap` });
  });
});

export const repeatCreateSchema = z.object({ ...shared, dates, publish: z.boolean() }).strict().superRefine(checkRules);
export const repeatClashSchema = z.object({ dates }).strict();
/** The new dates get the name, focus, group and booking of the session in the URL. lastDate: the last date the coach saw. */
export const repeatExtendSchema = z.object({ dates, publish: z.boolean(), lastDate: sessionDateSchema }).strict();

/**
 * The session form of one date, for that date and later ones or all to come. includeChanged: also the dates whose value
 * differs from the one this date had. Without planId nothing is saved: the answer says what would happen.
 */
export const repeatChangeSchema = sessionUpdateSchema.safeExtend({ scope: z.enum(["later", "all"]), includeChanged: z.boolean(), planId: z.string().min(1).optional() });
export const repeatCancelSchema = z.object({
  sessionIds: z.array(z.string().uuid()).min(1, "Choose at least one date").max(1000), note: optionalText(SESSION_CANCEL_NOTE_MAX).optional(),
}).strict();

export type RepeatPattern = z.infer<typeof repeatPatternSchema>;
export type RepeatFormInput = z.infer<typeof repeatFormSchema>;
export type RepeatDate = z.infer<typeof repeatDate>;
export type RepeatCreateInput = z.infer<typeof repeatCreateSchema>;
export type RepeatExtendInput = z.infer<typeof repeatExtendSchema>;
export type RepeatChangeInput = z.infer<typeof repeatChangeSchema>;
export type RepeatCancelInput = z.infer<typeof repeatCancelSchema>;

/** Every date of the pattern in time order; more than REPEAT_DATES_MAX when it has too many */
export function repeatDates({ weeklyTimes, startsOn, everyWeeks, ends, count, until }: RepeatPattern): RepeatDate[] {
  const period = 7 * everyWeeks;
  const limit = ends === "count" ? count! : REPEAT_DATES_MAX + 1;
  // Enough periods for that many dates, also when every weekday of the first week is over
  const enough = addDays(mondayOf(startsOn), period * (Math.ceil(limit / weeklyTimes.length) + 1));
  const end = ends === "until" && addDays(until!, 1) < enough ? addDays(until!, 1) : enough;
  const firstWeek = Date.parse(mondayOf(startsOn));
  return weeklyTimes
    .flatMap(({ dayOfWeek, ...place }: WeeklyTimeInput, slot) => weeklyDates(dayOfWeek, startsOn, end)
      .filter(({ week }) => ((Date.parse(week) - firstWeek) / 86_400_000) % period === 0)
      .map((d) => ({ slot, sessionDate: d.sessionDate, ...place })))
    .sort((a, b) => `${a.sessionDate} ${a.startTime}`.localeCompare(`${b.sessionDate} ${b.startTime}`))
    .slice(0, limit);
}

/** Another session at the same location at that time. A warning: some places have room for both. */
export interface RepeatClash { sessionDate: string; startTime: string; name: string; otherStartTime: string; otherEndTime: string }

/** What changes together. time: day, start and end. booking: who books, and hidden. */
export type RepeatField = "time" | "location" | "spots" | "name" | "focus" | "booking" | "publish";
/** changed: it has its own value. requests: families asked for it as it is. past: the new time is over there. */
export type RepeatStayReason = "changed" | "requests" | "past";
export interface RepeatChangePlan {
  planId: string;
  /** What the dates and bookings were when the plan was made: when they change, so does the planId */
  basis: string;
  /** What changes on the same weekly time, and on every weekly time */
  weeklyTimeFields: RepeatField[];
  everyDayFields: RepeatField[];
  dates: Array<{ sessionId: string; from: string; to: string; startTime: string }>;
  /** Keep these fields as they are */
  stays: Array<{ sessionId: string; sessionDate: string; startTime: string; reason: RepeatStayReason; fields: RepeatField[] }>;
  /** Booked on the dates that change */
  athletes: number;
  /** Of these, the ones whose family gets an email */
  emailed: number;
}
