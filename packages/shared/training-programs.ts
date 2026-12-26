import { z } from "zod";
import { enrollmentEndReasonEnum, trainingProgramStatusEnum } from "./schema/enums";
import type { BookingOverride } from "./session-bookings";
import { addDays, mondayOf, sessionDateSchema, sessionFields, type SessionLocationView } from "./training-sessions";

/** Programs: weekly times and enrollments (AM-FEAT-038, requirements G1-G14). The same schemas validate the web form and the API. */

export const PROGRAM_WEEKLY_TIMES_MAX = 14;
export const PROGRAM_WEEKS_MAX = 52;

const { name, levels, startTime, endTime, locationId, spots } = sessionFields;

const place = { startTime, endTime, locationId, spots };
const endAfterStart = (v: { startTime: string; endTime: string }, ctx: z.RefinementCtx) => {
  if (v.endTime <= v.startTime) ctx.addIssue({ code: "custom", path: ["endTime"], message: "The end time must be after the start time" });
};
/** 0 = Sunday, as getUTCDay() */
const dayOfWeek = z.number("Choose a day").int().min(0).max(6);
export const weeklyTimeSchema = z.object({ dayOfWeek, ...place }).strict().superRefine(endAfterStart);

/** On one day, at the same time */
export const timesOverlap = (a: WeeklyTimeSlot, b: WeeklyTimeSlot) => a.dayOfWeek === b.dayOfWeek && a.startTime < b.endTime && b.startTime < a.endTime;
type WeeklyTimeSlot = { dayOfWeek: number; startTime: string; endTime: string };

/** Of a program or a repeating session */
export const weeklyTimesSchema = z.array(weeklyTimeSchema).min(1, "Add at least one weekly time").max(PROGRAM_WEEKLY_TIMES_MAX).superRefine((times, ctx) => {
  times.forEach((t, i) => {
    if (times.slice(0, i).some((o) => timesOverlap(o, t))) {
      ctx.addIssue({ code: "custom", path: [i, "startTime"], message: "This overlaps another weekly time" });
    }
  });
});
export type WeeklyTimeInput = z.infer<typeof weeklyTimeSchema>;

const weeks = z.number("Enter the number of weeks").int("Enter a whole number").min(1, "At least 1 week").max(PROGRAM_WEEKS_MAX);
const fields = { name, weeks, levels, shownPublicly: z.boolean(), weeklyTimes: weeklyTimesSchema };
export const programFormSchema = z.object(fields).strict();
/** publish: false saves a draft */
export const programCreateSchema = z.object({ ...fields, publish: z.boolean() }).strict();
/** publish: false leaves the status as it is. updatedAt is the value the coach loaded; an older one is refused. Without weeklyTimes they stay as they are. */
export const programUpdateSchema = z.object({ ...fields, weeklyTimes: fields.weeklyTimes.optional(), publish: z.boolean(), updatedAt: z.string().datetime() }).strict();

const enrollment = {
  athleteId: z.string().uuid("Choose an athlete"),
  startDate: sessionDateSchema,
  weeklyTimeIds: z.array(z.string().uuid()).min(1, "Choose at least one weekly time").max(PROGRAM_WEEKLY_TIMES_MAX),
};
export const enrollmentPreviewSchema = z.object(enrollment).strict();
/**
 * planId: the plan the coach saw, with its warnings; another one is refused. fullDates: for the key of each full date, add
 * the athlete past the limit, skip the date, or the id of another weekly time in that week (G4).
 */
const confirmedPlan = { planId: z.string().min(1), fullDates: z.record(z.string(), z.union([z.enum(["add", "skip"]), z.string().uuid()])).default({}) };
export const enrollmentCreateSchema = z.object({ ...enrollment, ...confirmedPlan }).strict();

/** G8: the weekly times one athlete has from that day on */
const timesChange = { fromDate: sessionDateSchema, weeklyTimeIds: enrollment.weeklyTimeIds };
export const timesPreviewSchema = z.object(timesChange).strict();
export const timesChangeSchema = z.object({ ...timesChange, ...confirmedPlan }).strict();
/** G10: the first day without the athlete */
export const enrollmentRemoveSchema = z.object({ fromDate: sessionDateSchema }).strict();

// Without planId nothing is saved: the answer says what would happen, with the planId that confirms it.
const planId = z.string().min(1).optional();
/** G9: sessionId is the cancelled date */
export const makeupFormSchema = z.object({ sessionDate: sessionDateSchema, ...place }).strict().superRefine(endAfterStart);
export const makeupSchema = z.object({ sessionId: z.string().uuid(), sessionDate: sessionDateSchema, ...place, planId }).strict().superRefine(endAfterStart);
/** G14: fromWeek is any day in the first week with the new time; weeklyTime null ends it */
export const weeklyTimeChangeFormSchema = z.object({ fromWeek: sessionDateSchema, dayOfWeek, ...place }).strict().superRefine(endAfterStart);
export const weeklyTimeChangeSchema = z.object({ fromWeek: sessionDateSchema, weeklyTime: weeklyTimeSchema.nullable(), planId }).strict();

export type ProgramFormInput = z.infer<typeof programFormSchema>;
export type ProgramCreateInput = z.infer<typeof programCreateSchema>;
export type ProgramUpdateInput = z.infer<typeof programUpdateSchema>;
export type EnrollmentPreviewInput = z.infer<typeof enrollmentPreviewSchema>;
export type EnrollmentCreateInput = z.infer<typeof enrollmentCreateSchema>;
export type TimesPreviewInput = z.infer<typeof timesPreviewSchema>;
export type TimesChangeInput = z.infer<typeof timesChangeSchema>;
export type MakeupInput = z.infer<typeof makeupSchema>;
export type WeeklyTimeChangeInput = z.infer<typeof weeklyTimeChangeSchema>;

/** Every date of one weekly time from startDate up to, not including, endDate, with its week (the Monday). N weeks always have N dates (G3). */
export function weeklyDates(dayOfWeek: number, startDate: string, endDate: string): Array<{ week: string; sessionDate: string }> {
  const dates = [];
  for (let date = dateInWeek(dayOfWeek, mondayOf(startDate)); date < endDate; date = addDays(date, 7)) {
    if (date >= startDate) dates.push({ week: mondayOf(date), sessionDate: date });
  }
  return dates;
}

/** week: its Monday */
export const dateInWeek = (dayOfWeek: number, week: string): string => addDays(week, (dayOfWeek + 6) % 7);

export interface WeeklyTimeView {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  location: SessionLocationView;
  spots: number;
  /** Mondays: it holds from startsOn (null: from the beginning) up to, not including, endsOn (null: open) */
  startsOn: string | null;
  endsOn: string | null;
  /** The same for a weekly time and the ones that replaced it (G14): an athlete has all of them, one after the other */
  groupId: string;
}

/** Coaches only: it has addresses and counts */
export interface ProgramView extends Omit<ProgramFormInput, "weeklyTimes"> {
  id: string;
  organizationId: string;
  status: (typeof trainingProgramStatusEnum)[number];
  timeZone: string;
  weeklyTimes: WeeklyTimeView[];
  /** Enrollments that have not ended, also those that start later */
  enrolledCount: number;
  /** It cannot be deleted, and its length, levels and weekly times are fixed */
  everEnrolled: boolean;
  updatedAt: string;
}

export interface EnrollmentView {
  id: string;
  athleteId: string;
  name: string;
  /** From today on, or at the end when it is over. from and until (the first day without it) only when they differ from the enrollment's. */
  weeklyTimes: Array<{ id: string; from: string | null; until: string | null }>;
  startDate: string;
  /** The first day after it */
  endDate: string;
  endedOn: string | null;
  endReason: (typeof enrollmentEndReasonEnum)[number] | null;
  current: boolean;
}

/** Coaches only: it has athletes' names */
export interface ProgramDetail extends ProgramView {
  enrollments: EnrollmentView[];
  /** Without a make-up date (G9); the dates of a weekly time that was ended are left out */
  cancelledDates: Array<{ sessionId: string; sessionDate: string; startTime: string; endTime: string; location: SessionLocationView; spots: number }>;
}

/** book: a free spot. full: the coach decides. already_booked: the coach added the athlete before. The others are skipped (G3, G5, G8); moved: to a day outside the enrollment. */
export type PlannedDateStatus = "book" | "full" | "already_booked" | "past" | "cancelled" | "moved" | "cancelled_by_family" | "removed_by_coach";

export interface PlannedDate {
  /** Weekly time and week: stays the same when the date is moved */
  key: string;
  weeklyTimeId: string;
  sessionDate: string;
  startTime: string;
  endTime: string;
  /** The public area */
  location: string;
  status: PlannedDateStatus;
  /** Only with status book or full: the athlete fits none of the program's levels on that date. The coach confirms it with the plan. */
  wrongLevel?: true;
  /** Only with status moved: the new date. sessionDate is then the date it had in the program. */
  movedTo?: string;
}

export interface EnrollmentPlan {
  planId: string;
  /** The first day after it */
  endDate: string;
  /** alternatives: for a full date, the program's other times in that week with a free spot */
  dates: Array<PlannedDate & { alternatives: PlannedDate[] }>;
  /** What holds for every date; a full date and another level are on the date itself */
  warnings: Array<Exclude<BookingOverride, "over_capacity" | "wrong_level">>;
  /** Names of other programs the athlete is in during these weeks (G13) */
  otherPrograms: string[];
  missingWaiver: boolean;
}

/** G8. removed: the dates the athlete no longer has. */
export interface TimesPlan extends EnrollmentPlan {
  removed: Array<Omit<PlannedDate, "status">>;
}

export interface MakeupPlan {
  planId: string;
  placed: Array<{ name: string; warnings: BookingOverride[] }>;
  notPlaced: Array<{ name: string; reason: string }>;
}

export interface WeeklyTimeChangePlan {
  planId: string;
  /** The dates that exist; to is null when the weekly time ends */
  dates: Array<{ from: string; to: string | null }>;
  /** Dates the coach moved alone: they stay as they are */
  stays: string[];
  /** Athletes booked on the dates */
  athletes: number;
  /** They fitted the levels of the program before, but not on the new date, so they are no longer booked on it. Never those a coach added past the level. */
  notMoved: Array<{ name: string; sessionDate: string }>;
}
