import { z } from "zod";
import { enrollmentEndReasonEnum, trainingProgramStatusEnum } from "./schema/enums";
import type { BookingOverride } from "./session-bookings";
import { addDays, mondayOf, sessionDateSchema, sessionFormSchema, type SessionLocationView } from "./training-sessions";

/** Programs: weekly times and enrollments (AM-FEAT-038, requirements G1-G7 and G11-G13). The same schemas validate the web form and the API. */

export const PROGRAM_WEEKLY_TIMES_MAX = 14;

const { name, weeks, ageGroup, startTime, endTime, locationId, spots } = sessionFormSchema.shape;

export const weeklyTimeSchema = z.object({
  /** 0 = Sunday, as getUTCDay() */
  dayOfWeek: z.number("Choose a day").int().min(0).max(6), startTime, endTime, locationId, spots,
}).strict().superRefine((v, ctx) => {
  if (v.endTime <= v.startTime) ctx.addIssue({ code: "custom", path: ["endTime"], message: "The end time must be after the start time" });
});

const fields = {
  name, weeks, ageGroup, shownPublicly: z.boolean(),
  weeklyTimes: z.array(weeklyTimeSchema).min(1, "Add at least one weekly time").max(PROGRAM_WEEKLY_TIMES_MAX).superRefine((times, ctx) => {
    times.forEach((t, i) => {
      if (times.slice(0, i).some((o) => o.dayOfWeek === t.dayOfWeek && o.startTime < t.endTime && t.startTime < o.endTime)) {
        ctx.addIssue({ code: "custom", path: [i, "startTime"], message: "This overlaps another weekly time" });
      }
    });
  }),
};
export const programFormSchema = z.object(fields).strict();
/** publish: false saves a draft */
export const programCreateSchema = z.object({ ...fields, publish: z.boolean() }).strict();
/** publish: false leaves the status as it is. updatedAt is the value the coach loaded; an older one is refused. */
export const programUpdateSchema = z.object({ ...fields, publish: z.boolean(), updatedAt: z.string().datetime() }).strict();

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
export const enrollmentCreateSchema = z.object({
  ...enrollment,
  planId: z.string().min(1),
  fullDates: z.record(z.string(), z.union([z.enum(["add", "skip"]), z.string().uuid()])).default({}),
}).strict();

export type ProgramFormInput = z.infer<typeof programFormSchema>;
export type ProgramCreateInput = z.infer<typeof programCreateSchema>;
export type ProgramUpdateInput = z.infer<typeof programUpdateSchema>;
export type EnrollmentPreviewInput = z.infer<typeof enrollmentPreviewSchema>;
export type EnrollmentCreateInput = z.infer<typeof enrollmentCreateSchema>;

/** Every date of one weekly time in a program of N weeks from startDate, with its week (the Monday). Always N dates (G3). */
export function weeklyDates(dayOfWeek: number, startDate: string, weekCount: number): Array<{ week: string; sessionDate: string }> {
  const first = addDays(startDate, (dayOfWeek - new Date(`${startDate}T00:00:00Z`).getUTCDay() + 7) % 7);
  return Array.from({ length: weekCount }, (_, i) => addDays(first, 7 * i)).map((sessionDate) => ({ week: mondayOf(sessionDate), sessionDate }));
}

export interface WeeklyTimeView {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  location: SessionLocationView;
  spots: number;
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
  /** It cannot be deleted, and its length, youth or adult and weekly times are fixed */
  everEnrolled: boolean;
  updatedAt: string;
}

export interface EnrollmentView {
  id: string;
  athleteId: string;
  name: string;
  weeklyTimeIds: string[];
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
}

/** book: a free spot. full: the coach decides. already_booked: the coach added the athlete before. The others are skipped (G3, G5); moved: to a day outside the enrollment. */
export type PlannedDateStatus = "book" | "full" | "already_booked" | "past" | "cancelled" | "moved" | "wrong_age_group";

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
  /** Only with status moved: the new date. sessionDate is then the date it had in the program. */
  movedTo?: string;
}

export interface EnrollmentPlan {
  planId: string;
  /** The first day after it */
  endDate: string;
  /** alternatives: for a full date, the program's other times in that week with a free spot */
  dates: Array<PlannedDate & { alternatives: PlannedDate[] }>;
  warnings: Array<Exclude<BookingOverride, "over_capacity">>;
  /** Names of other programs the athlete is in during these weeks (G13) */
  otherPrograms: string[];
  missingWaiver: boolean;
}
