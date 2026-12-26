import { z } from "zod";
import { COPPA_AGE_THRESHOLD, birthYearProvesAge, isUnder13OrUnknownDob } from "./coppa-utils";
import { sessionAgeGroupEnum, sessionLevelEnum } from "./schema/enums";
import { SESSION_PHONE_MAX, SESSION_TEXT_MAX, isPhoneNumber, optionalText } from "./session-settings";

/** One athlete in one organization's session schedule (AM-FEAT-038): pause, waiver marks and safety info. */

export type SessionAgeGroup = (typeof sessionAgeGroupEnum)[number];
export type SessionLevel = (typeof sessionLevelEnum)[number];
export type SessionClearance = "cleared" | "paused" | "needs_consent" | "needs_age_group";
/** What decides whether an athlete was an adult on a date */
export interface AgeFacts { birthDate: string | null; coachSetGroup: SessionAgeGroup | null }

/** Today (YYYY-MM-DD) in an IANA time zone */
export const todayIn = (timeZone: string): string => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

/**
 * 18 or over on that date (B2); dates are YYYY-MM-DD. The group the coach set counts only without a date of birth
 * (B10). An unknown age is not adult.
 */
export const isAdultOn = (athlete: AgeFacts, date: string): boolean =>
  athlete.birthDate ? isAgeOn(athlete.birthDate, 18, date) : athlete.coachSetGroup === "adult";

/** That old or older on the date */
export function isAgeOn(birthDate: string, age: number, date: string): boolean {
  // Compared as text, so a leap-day birthday needs no real date: "2026-02-29" is after 28 February and before 1 March
  const [year, ...monthDay] = birthDate.split("-");
  return [Number(year) + age, ...monthDay].join("-") <= date;
}

/**
 * C1-C3 and B10 for an athlete member of the organization. An athlete who is or may be under 13 needs confirmed parental
 * consent. Without a date of birth the birth year must prove 13 (the rule of CoppaService.getAthletesBlockedFromAI) or
 * the coach must have said adult, and the coach must set the group.
 */
export function sessionClearance(
  athlete: AgeFacts & { pausedAt: Date | null; birthYear: number | null; coppaStatus: string },
): SessionClearance {
  const { birthDate, birthYear, coachSetGroup, coppaStatus } = athlete;
  if (athlete.pausedAt) return "paused";
  if (coppaStatus === "consent_revoked") return "needs_consent";
  const needsGroup = !birthDate && !coachSetGroup;
  if (coppaStatus !== "consented") {
    if (birthDate ? isUnder13OrUnknownDob(birthDate) : coppaStatus !== "not_applicable") return "needs_consent";
    if (!birthDate && !birthYearProvesAge(birthYear, COPPA_AGE_THRESHOLD) && (birthYear !== null || coachSetGroup === "youth")) return "needs_consent";
  }
  return needsGroup ? "needs_age_group" : "cleared";
}

/** O3: not voided, not older than the oldest accepted version, and signed by a parent or guardian or by an adult athlete */
export const isWaiverOnFile = (
  records: Array<{ waiverVersion: number; voidedAt: Date | string | null; signedOn: string; signedByGuardian: boolean }>,
  oldestAcceptedVersion: number,
  athlete: AgeFacts,
): boolean =>
  records.some((r) => !r.voidedAt && r.waiverVersion >= oldestAcceptedVersion && (r.signedByGuardian || isAdultOn(athlete, r.signedOn)));

export const sessionStatusSchema = z.object({
  paused: z.boolean().optional(),
  coachSetGroup: z.enum(sessionAgeGroupEnum).nullable().optional(),
}).strict().refine((v) => v.paused !== undefined || v.coachSetGroup !== undefined, "Nothing to update");

/** One tick: whoever sets it confirms that the signed copy exists, from a parent or guardian if the athlete was under 18 when it was signed (A3) */
export const waiverSchema = z.object({
  onFile: z.boolean(),
  /** The version the page shows; a tick for another one than the current is refused */
  waiverVersion: z.number().int().min(1),
}).strict();

export const safetyInfoSchema = z.object({
  emergencyContactName: optionalText(SESSION_TEXT_MAX),
  emergencyContactPhone: optionalText(SESSION_PHONE_MAX, isPhoneNumber, "Enter a phone number"),
}).strict().superRefine((v, ctx) => {
  if (v.emergencyContactName && !v.emergencyContactPhone) ctx.addIssue({ code: "custom", path: ["emergencyContactPhone"], message: "Enter the contact's phone number" });
  if (v.emergencyContactPhone && !v.emergencyContactName) ctx.addIssue({ code: "custom", path: ["emergencyContactName"], message: "Enter the contact's name" });
});

export type SessionStatusInput = z.infer<typeof sessionStatusSchema>;
export type WaiverInput = z.infer<typeof waiverSchema>;
export type SafetyInfoInput = z.infer<typeof safetyInfoSchema>;

/** One organization's entry in GET /api/athletes/:athleteId/session-info */
export interface SessionAthleteView {
  organizationId: string;
  organizationName: string;
  /** Null for the family: they never see the paused label (C4) or the waiver mark */
  coach: null | {
    status: SessionClearance;
    pausedAt: string | null;
    birthDate: string | null;
    /** Linked parents and their phone numbers. Null for a site admin who is not a coach or admin of the organization (R3). */
    parents: null | Array<{ name: string; phones: string[] }>;
    coachSetGroup: SessionAgeGroup | null;
    /** The levels the athlete fits today; none while the age is unknown */
    levels: SessionLevel[];
    /** False for a coach or admin who looks at themself and is not (known to be) an adult */
    canEdit: boolean;
    waiver: {
      required: boolean;
      currentVersion: number;
      onFile: boolean;
      /** Marked before, but nothing counts any more: a new version, or the athlete signed and turned out to be a minor */
      signAgain: boolean;
      /** Of the newest record that counts. The name is null when that coach was deleted. */
      markedByName: string | null;
      markedAt: string | null;
    };
  };
  /** Null for a site admin who is not a coach or admin of the organization (R3) */
  safety: null | (SafetyInfoInput & {
    /** Null when nothing was saved yet. A save must send it back. */
    updatedAt: string | null;
    canEdit: boolean;
  });
}
