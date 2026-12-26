import { z } from "zod";
import { isRealDate } from "./coach-notes";
import { stripControlChars } from "./eval-report-config";
import { bookingOverrideEnum, evaluationPaymentEnum, evaluationRequestStatusEnum, injuryAnswerEnum } from "./schema/enums";
import { SESSION_PHONE_MAX, isPhoneNumber } from "./session-settings";

/** A family asks for an evaluation without an account (AM-FEAT-038). The same schema validates the web form and the API. */

export const EVALUATION_NAME_MAX = 100;
export const EVALUATION_EMAIL_MAX = 254;
/** The link in the email works this long */
export const EVALUATION_CONFIRM_HOURS = 48;
/** Requests of one email address that can wait at the same time, per organization. Also a coach's invitations to one mailbox in EVALUATION_INVITE_HOURS that nobody accepted. */
export const EVALUATION_MAX_LIVE = 3;
/** Requests of one organization that nobody confirmed yet: each one sent an email to an address nobody has proven */
export const EVALUATION_MAX_UNCONFIRMED = 50;

/** The place is kept this long for parental consent, but not past the start of the session. The time to pay is a setting (evaluationHoldHours). */
export const EVALUATION_CONSENT_HOURS = 72;

/** A coach's invitation can be accepted this long, but not past the start of the session. It holds no place. */
export const EVALUATION_INVITE_HOURS = 72;
/** Open invitations of one organization */
export const EVALUATION_MAX_INVITED = 50;

/** A refund note is deleted this long after it was marked paid. Provisional: the owner decides. */
export const EVALUATION_REFUND_DAYS = 180;

/** A list, not free text: nobody can type health details about a child into it */
export const EVALUATION_SPORTS = [
  "Baseball", "Basketball", "Football", "Hockey", "Lacrosse", "Soccer", "Softball", "Tennis", "Track & Field", "Volleyball", "Other",
] as const;

const name = (message: string) => z.string().transform(stripControlChars).pipe(z.string().min(1, message).max(EVALUATION_NAME_MAX));
const parentName = z.string().max(EVALUATION_NAME_MAX).nullable().transform((v) => v && (stripControlChars(v) || null));
/** Also when other fields are wrong, so the form shows every problem at once */
const when = ({ value }: { value: unknown }) => typeof value === "object" && value !== null;

const family = z.object({
  relation: z.enum(["parent", "self"], "Choose who the evaluation is for"),
  parentFirstName: parentName,
  parentLastName: parentName,
  contactEmail: z.string().trim().toLowerCase().pipe(z.string().max(EVALUATION_EMAIL_MAX).email("Enter an email address")),
  athleteFirstName: name("Enter a first name"),
  athleteLastName: name("Enter a last name"),
  birthDate: z.string().regex(/^(19|20)\d\d-\d\d-\d\d$/, "Enter a date of birth")
    .refine((v) => isRealDate(v) && v <= new Date().toISOString().slice(0, 10), "Enter a date of birth"),
});
type Family = Pick<z.infer<typeof family>, "relation" | "parentFirstName" | "parentLastName">;
/** For an athlete under 18 */
const parentNamed = (key: "parentFirstName" | "parentLastName", message: string) => {
  const problem = { path: [key], message, when };
  return [(v: Family) => v.relation !== "parent" || !!v[key], problem] as const;
};
/** One left in the form of an adult is dropped */
const noParentOfAdult = <T extends Family>(v: T) => (v.relation === "self" ? { ...v, parentFirstName: null, parentLastName: null } : v);

export const evaluationRequestSchema = family.extend({
  sessionId: z.string().uuid(),
  contactPhone: z.string().trim().max(SESSION_PHONE_MAX).refine(isPhoneNumber, "Enter a phone number"),
  sport: z.enum(EVALUATION_SPORTS, "Choose a sport"),
  // null: the organization does not ask. The server refuses it from one that does.
  injuryAnswer: z.enum(injuryAnswerEnum, "Choose an answer").nullable(),
}).strict()
  .refine(...parentNamed("parentFirstName", "Enter your first name"))
  .refine(...parentNamed("parentLastName", "Enter your last name"))
  .transform(noParentOfAdult);

export type EvaluationRequestInput = z.infer<typeof evaluationRequestSchema>;

/** A coach invites a family to a slot (Q10). newAthlete: the coach saw that a member may be the same athlete. wrongLevel: that the athlete fits none of the session's levels. */
export const evaluationInvitationSchema = family.extend({
  relation: z.enum(["parent", "self"], "Choose who gets the invitation"),
  payment: z.enum(["link", "waived"], "Choose what the family pays"),
  newAthlete: z.boolean().optional(),
  wrongLevel: z.boolean().optional(),
}).strict()
  .refine(...parentNamed("parentFirstName", "Enter the parent's first name"))
  .refine(...parentNamed("parentLastName", "Enter the parent's last name"))
  .transform(noParentOfAdult);

export type EvaluationInvitationInput = z.infer<typeof evaluationInvitationSchema>;

/** What the link of an invitation shows. No athlete's name: the address may be someone else's. */
export interface EvaluationInvitationView {
  status: "invited" | "awaiting_payment" | "awaiting_consent" | "booked";
  payment: EvaluationInvitationInput["payment"];
  organization: string;
  session: string;
  when: string;
  /** Accept, pay or give consent before then; null when it is booked, or when the place is no longer held */
  until: string | null;
  /** The organization's message after approval and its payment link, while the payment is due and the place is held */
  next: { message: string | null; url: string | null } | null;
  /** Only in the answer to accepting with nothing to pay: false when the consent email or the invitation to the account did not go out */
  emailed?: boolean;
}

/** What the confirm link shows. No athlete's name: the address may be someone else's. */
export interface EvaluationRequestLinkView {
  confirmed: boolean;
  organization: string;
  session: string;
  when: string;
  /** The organization's message and link after a request; null until it is confirmed */
  next: { message: string | null; url: string | null } | null;
}

/** The coach marks the payment. athleteId: a member the coach recognized; null makes a new athlete. accept: warnings the coach saw. */
export const evaluationCompleteSchema = z.object({
  payment: z.enum(evaluationPaymentEnum),
  athleteId: z.string().uuid().nullable(),
  accept: z.array(z.enum(bookingOverrideEnum)).optional(),
}).strict();
export type EvaluationCompleteInput = z.infer<typeof evaluationCompleteSchema>;

/** The coach books after parental consent */
export const evaluationBookSchema = evaluationCompleteSchema.pick({ accept: true });
export type EvaluationBookInput = z.infer<typeof evaluationBookSchema>;

/** One request, for the coaches and admins of its organization only */
export interface CoachEvaluationRequest {
  id: string;
  sessionId: string;
  sessionName: string;
  sessionDate: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  /** By the clock: a request whose time is over is expired, also before the cleanup job runs */
  status: Exclude<(typeof evaluationRequestStatusEnum)[number], "unconfirmed">;
  /** null: an invitation nobody accepted yet */
  confirmedAt: string | null;
  /** An approved request keeps its place until then. For an invitation: it can be accepted until then, and no place is held. */
  holdUntil: string | null;
  payment: (typeof evaluationPaymentEnum)[number] | null;
  athleteId: string | null;
  /** While it waits for consent */
  consent: "waiting" | "confirmed" | "refused" | null;
  athleteName: string;
  birthDate: string;
  /** null, like the phone and the injury answer: a coach invited the family, who had not sent a request */
  sport: string | null;
  /** null: the athlete is an adult */
  parentName: string | null;
  contactEmail: string;
  contactPhone: string | null;
  /** null: a coach invited the family, the organization did not ask, or the caller is a site admin without a role in the organization */
  injuryAnswer: (typeof injuryAnswerEnum)[number] | null;
  /** Members who may be the same athlete. Only a suggestion: the coach decides. */
  matches: Array<{ athleteId: string; name: string; birthDate: string | null }>;
}

/** A payment of an account that was deleted without parental consent, for the coach to refund */
export interface EvaluationRefundCheck {
  id: string;
  contactEmail: string;
  payment: (typeof evaluationPaymentEnum)[number];
  /** When the coach marked it */
  markedAt: string;
}

export interface CoachEvaluationRequests {
  requests: CoachEvaluationRequest[];
  refunds: EvaluationRefundCheck[];
  /** How long an approved request keeps its place */
  holdHours: number;
}

/** emailed: whether the invitation or the consent email went out; null when none was due */
export interface EvaluationOutcome {
  status: "booked" | "awaiting_consent";
  emailed: boolean | null;
}
