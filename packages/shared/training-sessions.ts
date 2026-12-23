import { z } from "zod";
import { isRealDate } from "./coach-notes";
import { stripControlChars } from "./eval-report-config";
import { sessionAgeGroupEnum, sessionBookingModeEnum, trainingSessionStatusEnum } from "./schema/enums";
import { SESSION_URL_MAX, isHttpUrl, optionalText } from "./session-settings";

/** Coach sessions and saved locations (AM-FEAT-038). The same schemas validate the web form and the API. */

export const SESSION_NAME_MAX = 100;
export const SESSION_FOCUS_MAX = 200;
export const SESSION_AREA_MAX = 100;
export const SESSION_ADDRESS_MAX = 300;
export const SESSION_SPOTS_MAX = 500;
export const SESSION_WEEKS_MAX = 52;
export const SESSION_CANCEL_NOTE_MAX = 200;

const requiredText = (max: number, message: string) => z.string().transform(stripControlChars).pipe(z.string().min(1, message).max(max));
const localTime = (message: string) => z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, message);

/** A local calendar date, YYYY-MM-DD */
export const sessionDateSchema = z.string().regex(/^20\d\d-\d\d-\d\d$/, "Choose a date").refine(isRealDate, "Choose a date");

/** Not with a user name: "https://google.com@example.com" opens example.com */
const isMapUrl = (value: string) => {
  if (!isHttpUrl(value)) return false;
  const { username, password } = new URL(value);
  return !username && !password;
};

export const sessionLocationSchema = z.object({
  publicArea: requiredText(SESSION_AREA_MAX, "Enter the public area"),
  address: optionalText(SESSION_ADDRESS_MAX),
  // Stored as the browser reads it: no spaces or quotes in an email
  mapUrl: optionalText(SESSION_URL_MAX, isMapUrl, "Paste the full link. It starts with https://")
    .transform((v) => v && new URL(v).href).pipe(z.string().max(SESSION_URL_MAX).nullable()),
}).strict().refine((v) => v.address || v.mapUrl, { path: ["address"], message: "Enter an address, a map link, or both" });

const fields = {
  name: requiredText(SESSION_NAME_MAX, "Enter a name"),
  focus: z.string().nullable().transform((v) => (v === null ? null : stripControlChars(v) || null)).pipe(z.string().max(SESSION_FOCUS_MAX).nullable()),
  ageGroup: z.enum(sessionAgeGroupEnum, "Choose youth or adult"),
  locationId: z.string().uuid("Choose a location"),
  sessionDate: sessionDateSchema,
  startTime: localTime("Enter a start time"),
  endTime: localTime("Enter an end time"),
  spots: z.number("Enter the number of spots").int("Enter a whole number").min(1, "At least 1 spot").max(SESSION_SPOTS_MAX),
  bookingMode: z.enum(sessionBookingModeEnum),
  hidden: z.boolean(),
};
/** How many weekly sessions to create, the first one included */
const weeks = z.number("Enter the number of weeks").int("Enter a whole number").min(1, "At least 1 week").max(SESSION_WEEKS_MAX);

function checkRules(v: { startTime: string; endTime: string; hidden: boolean; bookingMode: string }, ctx: z.RefinementCtx) {
  if (v.endTime <= v.startTime) ctx.addIssue({ code: "custom", path: ["endTime"], message: "The end time must be after the start time" });
  if (v.hidden && v.bookingMode === "open") ctx.addIssue({ code: "custom", path: ["hidden"], message: "Only a coach-assigned session can be hidden" });
}

export const sessionFormSchema = z.object({ ...fields, weeks }).strict().superRefine(checkRules);

/** publish: false saves a draft */
export const sessionCreateSchema = z.object({ ...fields, weeks, publish: z.boolean() }).strict().superRefine(checkRules);

/** publish: false leaves the status as it is. updatedAt is the value the coach loaded; an older one is refused. */
export const sessionUpdateSchema = z.object({ ...fields, publish: z.boolean(), updatedAt: z.string().datetime() }).strict().superRefine(checkRules);

/** note: one line for the email to the booked families (E4) */
export const sessionCancelSchema = z.object({ note: optionalText(SESSION_CANCEL_NOTE_MAX).optional() }).strict();

export type SessionLocationInput = z.infer<typeof sessionLocationSchema>;
export type SessionFormInput = z.infer<typeof sessionFormSchema>;
export type SessionCreateInput = z.infer<typeof sessionCreateSchema>;
export type SessionUpdateInput = z.infer<typeof sessionUpdateSchema>;

export interface SessionLocationView extends SessionLocationInput {
  id: string;
  retired: boolean;
}

/** A session as coaches see it. Never send this to a family: it has the address, the map link and the number booked. */
export interface CoachSessionView extends Omit<SessionFormInput, "locationId" | "weeks"> {
  id: string;
  organizationId: string;
  location: SessionLocationView;
  timeZone: string;
  status: (typeof trainingSessionStatusEnum)[number];
  programId: string | null;
  bookedCount: number;
  /** Booked athletes without a waiver on file */
  missingWaivers: number;
  /** An athlete was booked at some time: it cannot be deleted, and youth or adult is fixed */
  everBooked: boolean;
  /** Past its end time: its details are locked */
  ended: boolean;
  updatedAt: string;
}

export interface CoachSessionWeek {
  timeZone: string;
  /** Today in the organization's time zone */
  today: string;
  /** The Monday */
  weekStart: string;
  sessions: CoachSessionView[];
}

/** Calendar days on a YYYY-MM-DD date */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The Monday of the week that holds the date */
export const mondayOf = (date: string): string => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
