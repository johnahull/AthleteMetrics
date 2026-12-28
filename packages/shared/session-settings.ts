import { z } from "zod";
import { isRealDate } from "./coach-notes";
import { stripControlChars } from "./eval-report-config";

/** Organization session settings (AM-FEAT-038). The same schema validates the web form and the API. */

export const SESSION_SLUG_MAX = 60;
export const SESSION_TEXT_MAX = 200;
export const SESSION_PHONE_MAX = 30;
export const SESSION_URL_MAX = 2000;
/** The messages of an evaluation request: a few sentences, with line breaks */
export const SESSION_LONG_TEXT_MAX = 1000;

/** How long an approved evaluation request keeps its place while the family pays */
export const EVALUATION_HOLD_HOURS_DEFAULT = 72;
export const EVALUATION_HOLD_HOURS_MIN = 24;
export const EVALUATION_HOLD_HOURS_MAX = 168;

export const SESSION_MESSAGE_DEFAULTS = {
  messageNewVisitor: "Not training with us yet? Start with an evaluation.",
  messageFull: "This session is full. Text us about other times.",
  messageEmpty: "New sessions are posted here. Start with an evaluation.",
};

export function isHttpUrl(value: string): boolean {
  // The "//" is checked too: "https:example.com" parses, but a browser treats it as a relative link
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    new URL(value); // not URL.canParse: older phones lack it
    return true;
  } catch {
    return false;
  }
}

/** An IANA name. Intl also takes offsets ("+05:00") and abbreviations ("EST"), which do not follow clock changes. */
function isIanaTimeZone(value: string): boolean {
  if (value !== "UTC" && !value.includes("/")) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Trimmed text; blank becomes null */
export const optionalText = (max: number, isValid: (value: string) => boolean = () => true, message?: string) =>
  z.string().nullable()
    .transform((v) => (v === null ? null : stripControlChars(v) || null))
    .pipe(z.string().max(max).refine(isValid, message).nullable());

export const isPhoneNumber = (v: string) => /^[+(]?\d[\d\s().-]*$/.test(v) && v.replace(/\D/g, "").length >= 7;

/** Not with a user name: "https://google.com@example.com" opens example.com */
const isPlainWebLink = (value: string) => {
  if (!isHttpUrl(value)) return false;
  const { username, password } = new URL(value);
  return !username && !password;
};

/** A link that goes into an email. Stored as the browser reads it: no spaces or quotes. */
export const emailLink = optionalText(SESSION_URL_MAX, isPlainWebLink, "Paste the full link. It starts with https://")
  .transform((v) => v && new URL(v).href).pipe(z.string().max(SESSION_URL_MAX).nullable());

const link = optionalText(SESSION_URL_MAX, isHttpUrl, "Enter a full link that starts with http:// or https://");
const message = z.string().transform(stripControlChars).pipe(z.string().min(1, "Enter a message").max(SESSION_TEXT_MAX));

export const sessionSettingsSchema = z.object({
  sessionsEnabled: z.boolean(),
  publicPageEnabled: z.boolean(),
  publicSlug: z.string().nullable()
    .transform((v) => v?.trim().toLowerCase() || null)
    .pipe(z.string().min(3, "Use at least 3 characters").max(SESSION_SLUG_MAX)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use letters, numbers and single hyphens only").nullable()),
  timeZone: optionalText(64, isIanaTimeZone, "Choose a valid time zone"),
  websiteUrl: link,
  contactNumber: optionalText(SESSION_PHONE_MAX, isPhoneNumber, "Enter a phone number"),
  introSentence: optionalText(SESSION_TEXT_MAX),
  messageNewVisitor: message,
  messageFull: message,
  messageEmpty: message,
  evaluationUrl: link,
  messageAfterRequest: optionalText(SESSION_LONG_TEXT_MAX),
  afterRequestUrl: emailLink,
  messageAfterApproval: optionalText(SESSION_LONG_TEXT_MAX),
  paymentUrl: emailLink,
  evaluationHoldHours: z.number("Enter a number of hours").int("Enter whole hours")
    .min(EVALUATION_HOLD_HOURS_MIN, `Use ${EVALUATION_HOLD_HOURS_MIN} hours or more`).max(EVALUATION_HOLD_HOURS_MAX, `Use ${EVALUATION_HOLD_HOURS_MAX} hours or less`),
  evaluationAsksInjury: z.boolean(),
  waiverUrl: link,
  waiverRequired: z.boolean(),
  enrollmentAgreementUrl: emailLink.refine((v) => !v || v.startsWith("https://"), "Paste the full link. It starts with https://"),
  enrollmentAgreementVersion: optionalText(10, (v) => /^20\d\d-\d\d-\d\d$/.test(v) && isRealDate(v), "Choose a date"),
}).strict().superRefine((v, ctx) => {
  if (v.sessionsEnabled && !v.timeZone) ctx.addIssue({ code: "custom", path: ["timeZone"], message: "Choose a time zone to turn Sessions on" });
  if (v.publicPageEnabled && !v.publicSlug) ctx.addIssue({ code: "custom", path: ["publicSlug"], message: "Enter a link name to turn the public page on" });
});

export type SessionSettingsInput = z.infer<typeof sessionSettingsSchema>;

/** What an organization has before it saves anything */
export const DEFAULT_SESSION_SETTINGS: SessionSettingsInput = {
  sessionsEnabled: false,
  publicPageEnabled: false,
  publicSlug: null,
  timeZone: null,
  websiteUrl: null,
  contactNumber: null,
  introSentence: null,
  ...SESSION_MESSAGE_DEFAULTS,
  evaluationUrl: null,
  messageAfterRequest: null,
  afterRequestUrl: null,
  messageAfterApproval: null,
  paymentUrl: null,
  evaluationHoldHours: EVALUATION_HOLD_HOURS_DEFAULT,
  evaluationAsksInjury: true,
  waiverUrl: null,
  waiverRequired: false,
  enrollmentAgreementUrl: null,
  enrollmentAgreementVersion: null,
};

/** updatedAt of settings nobody has saved yet, also when only a waiver version was published */
export const SETTINGS_NEVER_SAVED = "1970-01-01T00:00:00.000Z";

/** A new waiver version is published on its own, never by saving the settings */
export const publishWaiverVersionSchema = z.object({
  everyoneMustSignAgain: z.boolean(),
  /** The version the admin saw: a retry or a second admin is refused instead of publishing twice */
  expectedCurrentVersion: z.number().int().min(1).max(2 ** 31 - 2),
}).strict();

/** The settings as the API returns them */
export interface SessionSettingsView extends SessionSettingsInput {
  waiverCurrentVersion: number;
  /** A signed waiver counts when its version is this or later */
  waiverOldestAcceptedVersion: number;
  /** When the settings were last saved; publishing a waiver version does not change it. A save must send it back. */
  updatedAt: string;
}
