import { z } from "zod";
import { stripControlChars } from "./eval-report-config";

/** Organization session settings (AM-FEAT-038). The same schema validates the web form and the API. */

export const SESSION_SLUG_MAX = 60;
export const SESSION_TEXT_MAX = 200;
export const SESSION_PHONE_MAX = 30;
export const SESSION_URL_MAX = 2000;

export const SESSION_MESSAGE_DEFAULTS = {
  messageNewVisitor: "Not training with us yet? Start with an evaluation.",
  messageFull: "This session is full. Text us about other times.",
  messageEmpty: "New sessions are posted here. Start with an evaluation.",
};

function isHttpUrl(value: string): boolean {
  // The "//" is checked too: "https:example.com" parses, but a browser treats it as a relative link
  return /^https?:\/\//i.test(value) && URL.canParse(value);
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
const optionalText = (max: number, isValid: (value: string) => boolean = () => true, message?: string) =>
  z.string().nullable()
    .transform((v) => (v === null ? null : stripControlChars(v) || null))
    .pipe(z.string().max(max).refine(isValid, message).nullable());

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
  contactNumber: optionalText(
    SESSION_PHONE_MAX, (v) => /^[+(]?\d[\d\s().-]*$/.test(v) && v.replace(/\D/g, "").length >= 7, "Enter a phone number",
  ),
  introSentence: optionalText(SESSION_TEXT_MAX),
  messageNewVisitor: message,
  messageFull: message,
  messageEmpty: message,
  evaluationUrl: link,
  waiverUrl: link,
  waiverRequired: z.boolean(),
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
  waiverUrl: null,
  waiverRequired: false,
};

/** A new waiver version is published on its own, never by saving the settings */
export const publishWaiverVersionSchema = z.object({ everyoneMustSignAgain: z.boolean() }).strict();

/** The settings as the API returns them */
export interface SessionSettingsView extends SessionSettingsInput {
  waiverCurrentVersion: number;
  /** A signed waiver counts when its version is this or later */
  waiverOldestAcceptedVersion: number;
}
