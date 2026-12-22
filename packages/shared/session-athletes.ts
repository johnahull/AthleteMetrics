import { z } from "zod";
import { isRealDate } from "./coach-notes";
import { isUnder13OrUnknownDob } from "./coppa-utils";
import { stripControlChars } from "./eval-report-config";
import { sessionAgeGroupEnum } from "./schema/enums";
import { SESSION_PHONE_MAX, SESSION_TEXT_MAX, isPhoneNumber, optionalText } from "./session-settings";

/** One athlete in one organization's session schedule (AM-FEAT-038): pause, waiver marks and safety info. */

export const MEDICAL_NOTES_MAX = 2000;

export type SessionAgeGroup = (typeof sessionAgeGroupEnum)[number];
export type SessionClearance = "cleared" | "paused" | "needs_consent";

/** Today (YYYY-MM-DD) in an IANA time zone */
export const todayIn = (timeZone: string): string => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

/**
 * 18 or over on that date (B2); dates are YYYY-MM-DD. The group the coach set counts only without a date of birth
 * (B10). An unknown age is not adult.
 */
export function isAdultOn(athlete: { birthDate: string | null; coachSetGroup: SessionAgeGroup | null }, date: string): boolean {
  if (!athlete.birthDate) return athlete.coachSetGroup === "adult";
  const [year, ...monthDay] = athlete.birthDate.split("-");
  return [Number(year) + 18, ...monthDay].join("-") <= date;
}

/** C1-C3 for an athlete member of the organization. An athlete under 13 needs confirmed parental consent. */
export function sessionClearance(athlete: { pausedAt: Date | null; birthDate: string | null; coppaStatus: string }): SessionClearance {
  if (athlete.pausedAt) return "paused";
  const { birthDate, coppaStatus } = athlete;
  if (coppaStatus === "consented") return "cleared";
  const needsConsent = coppaStatus === "consent_revoked" || (birthDate ? isUnder13OrUnknownDob(birthDate) : coppaStatus !== "not_applicable");
  return needsConsent ? "needs_consent" : "cleared";
}

/** O3: a record counts unless it is voided or older than the oldest accepted version */
export const isWaiverOnFile = (records: Array<{ waiverVersion: number; voidedAt: Date | string | null }>, oldestAcceptedVersion: number): boolean =>
  records.some((r) => !r.voidedAt && r.waiverVersion >= oldestAcceptedVersion);

export const sessionStatusSchema = z.object({
  paused: z.boolean().optional(),
  coachSetGroup: z.enum(sessionAgeGroupEnum).nullable().optional(),
}).strict().refine((v) => v.paused !== undefined || v.coachSetGroup !== undefined, "Nothing to update");

const requiredText = (message: string) => z.string().transform(stripControlChars).pipe(z.string().min(1, message).max(SESSION_TEXT_MAX));

export const waiverMarkSchema = z.object({
  signerName: requiredText("Enter the signer's name"),
  signedOn: z.string().refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && isRealDate(v), "Enter the date signed"),
  waiverVersion: z.number().int().min(1),
  copyLocation: requiredText("Enter where the copy is kept"),
  /** The coach confirms a parent or guardian signed; required when the athlete was a minor on the date signed (A3) */
  signedByGuardian: z.boolean(),
}).strict();

export const safetyInfoSchema = z.object({
  emergencyContactName: optionalText(SESSION_TEXT_MAX),
  emergencyContactPhone: optionalText(SESSION_PHONE_MAX, isPhoneNumber, "Enter a phone number"),
  medicalNotes: optionalText(MEDICAL_NOTES_MAX),
}).strict().superRefine((v, ctx) => {
  if (v.emergencyContactName && !v.emergencyContactPhone) ctx.addIssue({ code: "custom", path: ["emergencyContactPhone"], message: "Enter the contact's phone number" });
  if (v.emergencyContactPhone && !v.emergencyContactName) ctx.addIssue({ code: "custom", path: ["emergencyContactName"], message: "Enter the contact's name" });
});

export type SessionStatusInput = z.infer<typeof sessionStatusSchema>;
export type WaiverMarkInput = z.infer<typeof waiverMarkSchema>;
export type SafetyInfoInput = z.infer<typeof safetyInfoSchema>;

export interface WaiverRecordView {
  id: string;
  signerName: string;
  signedOn: string;
  waiverVersion: number;
  copyLocation: string;
  markedByName: string | null;
  createdAt: string;
  voidedAt: string | null;
  voidedByName: string | null;
}

/** One organization's entry in GET /api/athletes/:athleteId/session-info */
export interface SessionAthleteView {
  organizationId: string;
  organizationName: string;
  /** Null for the family: they never see the paused label (C4) or the waiver records */
  coach: null | {
    status: SessionClearance;
    pausedAt: string | null;
    birthDate: string | null;
    coachSetGroup: SessionAgeGroup | null;
    waiver: { required: boolean; currentVersion: number; oldestAcceptedVersion: number; onFile: boolean; records: WaiverRecordView[] };
  };
  /** Null for a site admin who is not a coach or admin of the organization (R3) */
  safety: null | (SafetyInfoInput & {
    /** Null when nothing was saved yet. A save must send it back. */
    updatedAt: string | null;
    canEdit: boolean;
  });
}
