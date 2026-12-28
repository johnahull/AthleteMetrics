/**
 * The coach answers evaluation requests (AM-FEAT-038): approve, decline, mark paid, book.
 *
 * The routes check the caller's access. Every change holds the session row, so of two approvals of the last place one
 * wins. An approved request takes the place until hold_until, and can still be booked after that while a place is free.
 * Before the coach marks it paid there is no account; then the athlete, the parent link and the booking are saved
 * together, and invitations go out after that.
 *
 * What a family typed never changes an existing athlete: the coach chooses who it is, and that person is only booked.
 */

import crypto from "crypto";
import { and, asc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "../db";
import { evaluationRefundChecks, evaluationRequests, INVITATION_PENDING_PASSWORD, parentAthleteLinks, sessionAthleteSettings, sessionSettings, trainingSessions, userOrganizations, users } from "@shared/schema";
import { isMinorAge, isUnder13 } from "@shared/coppa-utils";
import { EVALUATION_CONSENT_HOURS, EVALUATION_INVITE_HOURS, type CoachEvaluationRequest, type EvaluationBookInput, type EvaluationCompleteInput, type EvaluationOutcome, type EvaluationRefundCheck } from "@shared/evaluation-requests";
import { storage } from "../storage";
import { coppaService } from "./coppa-service";
import { emailService, type SessionEmailContent } from "./email-service";
import { EVALUATION_ACCOUNT_PREFIX } from "./evaluation-account-cleanup";
import { decline, fitsByAge, footer, lockLimits, sendAll, sendDeclinedEmails, slotOf, whenText, withdrawInvitations } from "./evaluation-request-service";
import { bookAthlete, lockMember } from "./session-booking-service";
import { isSessionFull, lockSession, notFound, record, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { appUrl, momentText } from "./session-email-service";
import { hhmm } from "./training-session-service";

export type RequestRow = typeof evaluationRequests.$inferSelect;
/** For the record of the consent */
export type Client = { ip?: string; userAgent?: string };

const INVITATION_DAYS = 7; // storage.createInvitation
const CONSENT_PAUSE_MINUTES = 10;
const consentPauseStart = () => new Date(Date.now() - CONSENT_PAUSE_MINUTES * 60 * 1000);

/** By the clock, not by the cleanup job */
function statusOf(request: RequestRow, session: SessionRow) {
  const { status, holdUntil } = request;
  const open = status === "requested" || holdUntil !== null;
  const over = status === "invited" ? invitationEnds(request, session) <= new Date() : open && session.startsAt <= new Date();
  return over ? "expired" : status;
}

/** Not past the start of the session */
const deadline = (session: SessionRow, from: Date, hours: number) => new Date(Math.min(from.getTime() + hours * 60 * 60 * 1000, session.startsAt.getTime()));
const holdFrom = (session: SessionRow, hours: number) => deadline(session, new Date(), hours);
export const invitationEnds = ({ createdAt }: Pick<RequestRow, "createdAt">, session: SessionRow) => deadline(session, createdAt, EVALUATION_INVITE_HOURS);

/** An unconfirmed request does not exist for a coach */
export async function requestOrganizationId(id: string): Promise<string | undefined> {
  return (await db.select({ organizationId: evaluationRequests.organizationId }).from(evaluationRequests)
    .where(and(eq(evaluationRequests.id, id), ne(evaluationRequests.status, "unconfirmed"))))[0]?.organizationId;
}

/** Locks the session, then the request, which must still wait for this answer */
async function lockRequest(tx: Transaction, id: string, ...expected: Array<RequestRow["status"]>) {
  const [found] = await tx.select({ sessionId: evaluationRequests.sessionId }).from(evaluationRequests).where(eq(evaluationRequests.id, id));
  if (!found) throw notFound();
  const session = await lockSession(tx, found.sessionId);
  const [request] = await tx.select().from(evaluationRequests).where(eq(evaluationRequests.id, id)).for("update");
  if (!request) throw notFound();
  if (!expected.includes(statusOf(request, session))) {
    throw new SessionRuleError(409, "This request was already answered, or its time is over. Reload the page.", "answered");
  }
  return { session, request };
}

/** After the hold another family may have the place. During it, the place is this family's, also when the coach lowered the spots. */
async function requirePlace(tx: Transaction, { holdUntil, sessionId }: RequestRow) {
  if (holdUntil! <= new Date() && (await isSessionFull(tx, sessionId))) {
    throw new SessionRuleError(409, "The time of this family is over, and the session is full now. Remove an athlete first, or decline the request.", "full");
  }
}

/** No name in it: the history outlives the request. actorId null: the family, with the emailed link. */
export const recordAnswer = (tx: Transaction, session: SessionRow, requestId: string, action: string, actorId: string | null, values: object = {}) => record(tx, {
  organizationId: session.organizationId, entityType: "session", entityId: session.id, sessionId: session.id, action, newValues: { requestId, ...values },
  actorId, actorType: actorId ? "coach" : "email_link",
});

// List

export async function listRequests(organizationId: string, staff: boolean): Promise<CoachEvaluationRequest[]> {
  const rows = await db.select({ request: evaluationRequests, session: trainingSessions, coppaStatus: users.coppaStatus })
    .from(evaluationRequests)
    .innerJoin(trainingSessions, eq(trainingSessions.id, evaluationRequests.sessionId))
    .leftJoin(users, eq(users.id, evaluationRequests.athleteId))
    // Without contact: a booked one after the cleanup. Declined and never confirmed: a withdrawn invitation.
    .where(and(eq(evaluationRequests.organizationId, organizationId), ne(evaluationRequests.status, "unconfirmed"), isNotNull(evaluationRequests.contactEmail),
      or(ne(evaluationRequests.status, "declined"), isNotNull(evaluationRequests.confirmedAt))))
    .orderBy(asc(trainingSessions.startsAt), asc(evaluationRequests.confirmedAt), asc(evaluationRequests.id));
  const matches = await findMatches(organizationId);
  return rows.map(({ request: r, session: s, coppaStatus }) => {
    const status = statusOf(r, s) as CoachEvaluationRequest["status"];
    return {
      id: r.id, sessionId: s.id, sessionName: s.name, sessionDate: s.sessionDate, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime), timeZone: s.timeZone,
      status, confirmedAt: r.confirmedAt?.toISOString() ?? null,
      holdUntil: (r.status === "invited" ? invitationEnds(r, s) : r.holdUntil)?.toISOString() ?? null, payment: r.payment, athleteId: r.athleteId,
      consent: status !== "awaiting_consent" ? null : coppaStatus === "consented" ? "confirmed" : coppaStatus === "consent_revoked" ? "refused" : "waiting",
      athleteName: `${r.athleteFirstName} ${r.athleteLastName}`, birthDate: r.birthDate, sport: r.sport,
      parentName: r.parentFirstName && `${r.parentFirstName} ${r.parentLastName}`, contactEmail: r.contactEmail!, contactPhone: r.contactPhone,
      injuryAnswer: staff ? r.injuryAnswer : null,
      matches: matches.filter((m) => m.requestId === r.id).map(({ requestId, ...m }) => m),
    };
  });
}

/** Members of this organization only: the same name, the same birth date with one of the names, or the same email with the first name */
export function findMatches(organizationId: string, executor: Transaction | typeof db = db) {
  const same = (a: unknown, b: unknown) => sql`lower(trim(${a})) = lower(trim(${b}))`;
  const firstName = same(users.firstName, evaluationRequests.athleteFirstName);
  const lastName = same(users.lastName, evaluationRequests.athleteLastName);
  return executor.selectDistinct({ requestId: evaluationRequests.id, athleteId: users.id, name: users.fullName, birthDate: users.birthDate })
    .from(evaluationRequests)
    .innerJoin(userOrganizations, eq(userOrganizations.organizationId, evaluationRequests.organizationId))
    .innerJoin(users, eq(users.id, userOrganizations.userId))
    .where(and(
      eq(evaluationRequests.organizationId, organizationId), sql`${evaluationRequests.status} IN ('invited', 'requested', 'awaiting_payment')`, isNull(users.deletedAt),
      or(
        and(firstName, lastName),
        and(eq(users.birthDate, evaluationRequests.birthDate), or(firstName, lastName)),
        and(firstName, sql`${evaluationRequests.contactEmail} IN (SELECT lower(trim(e)) FROM unnest(array_append(${users.emails}, ${users.parentEmail})) e)`),
      ),
    ))
    .orderBy(asc(users.fullName), asc(users.id));
}

// Refunds: written by evaluation-account-cleanup.ts

export async function listRefundChecks(organizationId: string): Promise<EvaluationRefundCheck[]> {
  const rows = await db.select().from(evaluationRefundChecks).where(eq(evaluationRefundChecks.organizationId, organizationId))
    .orderBy(asc(evaluationRefundChecks.markedAt), asc(evaluationRefundChecks.id));
  return rows.map(({ id, contactEmail, payment, markedAt }) => ({ id, contactEmail, payment, markedAt: markedAt.toISOString() }));
}

export async function refundOrganizationId(id: string): Promise<string | undefined> {
  return (await db.select({ organizationId: evaluationRefundChecks.organizationId }).from(evaluationRefundChecks).where(eq(evaluationRefundChecks.id, id)))[0]?.organizationId;
}

export const dismissRefundCheck = (id: string) => db.delete(evaluationRefundChecks).where(eq(evaluationRefundChecks.id, id));

// Approve and decline

/** How long an approved request keeps its place. The routes work only for an organization that has settings. */
export async function holdHours(organizationId: string, executor: Pick<typeof db, "select"> = db): Promise<number> {
  return (await executor.select({ hours: sessionSettings.evaluationHoldHours }).from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId)))[0].hours;
}

export async function approveRequest(id: string, actorId: string): Promise<void> {
  const { session, request, declined } = await db.transaction(async (tx) => {
    const { session, request } = await lockRequest(tx, id, "requested");
    return { session, ...(await takePlace(tx, session, request, actorId)) };
  });
  void sendApprovedEmail(request, session).then(() => sendDeclinedEmails([{ sessionId: session.id, declined }]));
}

/** The caller holds the session and the request. An invitation is confirmed here too: the family accepted it. */
export async function takePlace(tx: Transaction, session: SessionRow, request: RequestRow, actorId: string) {
  if (session.status !== "published" || session.bookingMode !== "request") throw new SessionRuleError(409, "This session does not take requests.", "unavailable");
  if (await isSessionFull(tx, session.id)) throw new SessionRuleError(409, "This session is full. Remove an athlete first, or decline the request.", "full");
  const now = new Date();
  const held = { status: "awaiting_payment" as const, holdUntil: holdFrom(session, await holdHours(session.organizationId, tx)), confirmedAt: request.confirmedAt ?? now, updatedAt: now };
  await tx.update(evaluationRequests).set(held).where(eq(evaluationRequests.id, request.id));
  await (request.confirmedAt ? recordAnswer(tx, session, request.id, "request_approved", actorId) : recordAnswer(tx, session, request.id, "invitation_accepted", null));
  // With places left, the others can still be approved
  const declined = (await isSessionFull(tx, session.id))
    ? await decline(tx, and(eq(evaluationRequests.sessionId, session.id), eq(evaluationRequests.status, "requested"))) : [];
  // Recorded as the coach's, also when a family accepted: the invitation was the coach's decision
  for (const other of declined) await recordAnswer(tx, session, other.id, "request_declined", actorId);
  return { request: { ...request, ...held }, declined };
}

export async function sendApprovedEmail(request: RequestRow & { holdUntil: Date }, session: SessionRow): Promise<void> {
  try {
    const { organization, settings } = await slotOf(session.id);
    const deadline = momentText(request.holdUntil, session.timeZone);
    const waived = request.payment === "waived"; // only of an invitation, and then the coach books
    const content: SessionEmailContent = {
      subject: `Your evaluation ${request.invitation ? "time is held" : "is approved"}: ${organization}`,
      lines: [
        `${request.invitation ? `You accepted the invitation of ${organization}.` : `${organization} approved your evaluation request.`} ${waived ? "There is nothing to pay. It is booked once the coach confirms it." : "It is booked once the coach has your payment."}`,
        `${session.name}: ${whenText(session)}`,
        ...((!waived && settings.messageAfterApproval?.split(/\n+/)) || []),
        `The time is held for you until ${deadline}. After that, another family can get it.`,
        ...(settings.paymentUrl && !waived ? [{ label: "Pay for the evaluation", url: settings.paymentUrl }] : []),
        ...(settings.waiverUrl ? ["Sign the waiver before the evaluation:", { label: "Sign the waiver", url: settings.waiverUrl }] : []),
        footer(organization),
      ],
    };
    await sendAll([{ to: request.contactEmail!, content, key: `evalreq-approved:${request.id}` }]);
  } catch (error) {
    console.error("Evaluation approval email failed:", request.id, error instanceof Error ? error.name : "unknown error");
  }
}

export async function declineRequest(id: string, actorId: string): Promise<void> {
  const { sessionId, declined } = await db.transaction(async (tx) => {
    const { session, request } = await lockRequest(tx, id, "invited", "requested", "awaiting_payment", "awaiting_consent");
    if (request.status === "invited") {
      await recordAnswer(tx, session, id, "invitation_withdrawn", actorId);
      await withdrawInvitations(tx, eq(evaluationRequests.id, id));
      return { sessionId: session.id, declined: [] };
    }
    await recordAnswer(tx, session, id, "request_declined", actorId);
    return { sessionId: session.id, declined: await decline(tx, eq(evaluationRequests.id, id)) };
  });
  void sendDeclinedEmails([{ sessionId, declined }]);
}

// Mark paid, and book after consent

/** The coach approved the athlete, who is new and therefore paused */
const NEW_ATHLETE_ACCEPTS = ["over_capacity", "paused", "no_parent_email"] as const;

/**
 * The coach already confirmed that the birth date of the request fits none of the levels. While the place is held the
 * session keeps its date and levels, so the answer still counts; after that they may have changed, and the coach is asked.
 */
const levelConfirmed = (session: SessionRow, { holdUntil, birthDate }: RequestRow) => holdUntil! > new Date() && !fitsByAge(birthDate, session);

/** The request is booked first, so its own hold no longer counts as a place that is taken */
async function book(tx: Transaction, { id, sessionId }: RequestRow, athleteId: string, actorId: string, accept: EvaluationCompleteInput["accept"]) {
  await tx.update(evaluationRequests).set({ status: "booked", athleteId, holdUntil: null, updatedAt: new Date() }).where(eq(evaluationRequests.id, id));
  await bookAthlete(tx, { sessionId, athleteId, actor: { type: "coach", id: actorId }, accept });
}

export async function completeRequest(id: string, actorId: string, input: EvaluationCompleteInput, client: Client): Promise<EvaluationOutcome> {
  const completed = await db.transaction(async (tx) => {
    const { session, request } = await lockRequest(tx, id, "awaiting_payment");
    await requirePlace(tx, request);
    return complete(tx, session, request, actorId, input);
  });
  return tellNewAthlete(completed, actorId, client);
}

/** The caller holds the session and the request, which has its place. After the commit, call tellNewAthlete. */
export async function complete(tx: Transaction, session: SessionRow, request: RequestRow, actorId: string, { payment, athleteId, accept = [] }: EvaluationCompleteInput) {
  const { id } = request;
  // Before every row that names the athlete: its foreign key check would lock them too weakly, and the full lock in
  // bookAthlete then deadlocks with a deletion of the athlete.
  if (athleteId) await lockMember(tx, session.organizationId, athleteId);
  await tx.update(evaluationRequests).set({ payment }).where(eq(evaluationRequests.id, id));
  await recordAnswer(tx, session, id, "request_paid", actorId, { payment });
  if (athleteId) {
    await book(tx, request, athleteId, actorId, [...accept, "over_capacity"]);
    return { request, newAthleteId: null, needsConsent: false };
  }
  // Before the account and the consent email. The new hold then stands for this answer (levelConfirmed).
  if (!fitsByAge(request.birthDate, session) && !levelConfirmed(session, request) && !accept.includes("wrong_level")) {
    throw new SessionRuleError(409, "Confirm that you want to add this athlete.", "needs_confirmation", { warnings: ["wrong_level"] });
  }
  await lockLimits(tx, request.organizationId); // an invitation accepted now sees this account (hasNewMatch)
  const newAthleteId = await createPausedAthlete(tx, { ...request, payment }, actorId);
  const needsConsent = isUnder13(request.birthDate);
  if (needsConsent) {
    await tx.update(evaluationRequests).set({ status: "awaiting_consent", athleteId: newAthleteId, holdUntil: holdFrom(session, EVALUATION_CONSENT_HOURS), updatedAt: new Date() }).where(eq(evaluationRequests.id, id));
  } else {
    await book(tx, request, newAthleteId, actorId, [...NEW_ATHLETE_ACCEPTS, "wrong_level"]);
  }
  return { request, newAthleteId, needsConsent };
}

export async function tellNewAthlete({ request, newAthleteId, needsConsent }: Awaited<ReturnType<typeof complete>>, actorId: string, client: Client): Promise<EvaluationOutcome> {
  if (!newAthleteId) return { status: "booked", emailed: null };
  if (!needsConsent) return { status: "booked", emailed: await invite(request, newAthleteId, actorId) };
  return { status: "awaiting_consent", emailed: await askConsent(request, newAthleteId, client) };
}

const consentAnswered = () => new SessionRuleError(409, "The parent already answered. Reload the page.", "consent_answered");

async function askConsent(request: RequestRow, athleteUserId: string, client: Client): Promise<boolean> {
  const consent = await coppaService.initiateConsent({ athleteUserId, parentEmail: request.contactEmail!, organizationId: request.organizationId, onlyIfWaiting: true, ...client });
  if (consent.answered) throw consentAnswered();
  const sent = consent.success && !!consent.emailSent;
  // Not sent: the coach can try again at once
  if (!sent) await db.update(evaluationRequests).set({ updatedAt: consentPauseStart() }).where(and(eq(evaluationRequests.id, request.id), eq(evaluationRequests.status, "awaiting_consent")));
  return sent;
}

/** The email did not arrive. The earlier link stops working, and the time does not start again. While a request waits for consent, updated_at is the time of its last email. */
export async function resendConsent(id: string, client: Client): Promise<EvaluationOutcome> {
  const request = await db.transaction(async (tx) => {
    const { request } = await lockRequest(tx, id, "awaiting_consent");
    const [athlete] = await tx.select({ coppaStatus: users.coppaStatus, parentEmail: users.parentEmail }).from(users).where(eq(users.id, request.athleteId!));
    if (athlete?.coppaStatus !== "pending_consent") throw consentAnswered();
    if (athlete.parentEmail?.trim().toLowerCase() !== request.contactEmail) {
      throw new SessionRuleError(409, "The parent email on the profile is not the one in this request. An organization admin can send the consent email from the profile.", "other_parent_email");
    }
    await requirePlace(tx, request);
    if (request.updatedAt > consentPauseStart()) throw new SessionRuleError(409, `The consent email was just sent. Wait ${CONSENT_PAUSE_MINUTES} minutes before you send it again.`, "too_soon");
    await tx.update(evaluationRequests).set({ updatedAt: new Date() }).where(eq(evaluationRequests.id, id));
    return request;
  });
  return { status: "awaiting_consent", emailed: await askConsent(request, request.athleteId!, client) };
}

/** bookAthlete refuses while the consent is not confirmed (code needs_consent), or asks about another level, and then nothing changes */
export async function bookRequest(id: string, actorId: string, { accept = [] }: EvaluationBookInput): Promise<EvaluationOutcome> {
  const { request, athleteId } = await db.transaction(async (tx) => {
    const { session, request } = await lockRequest(tx, id, "awaiting_consent");
    if (!request.athleteId) throw notFound();
    await requirePlace(tx, request);
    await book(tx, request, request.athleteId, actorId, [...accept, ...NEW_ATHLETE_ACCEPTS, ...(levelConfirmed(session, request) ? ["wrong_level" as const] : [])]);
    return { request, athleteId: request.athleteId };
  });
  return { status: "booked", emailed: await invite(request, athleteId, actorId) };
}

/** An account without a password, like one a coach adds. Paused: the evaluation does not open training. */
async function createPausedAthlete(tx: Transaction, r: RequestRow, actorId: string): Promise<string> {
  const byParent = r.parentFirstName !== null;
  const username = `${EVALUATION_ACCOUNT_PREFIX}${crypto.randomUUID()}`;
  const { id } = await storage.createUser({
    username, password: INVITATION_PENDING_PASSWORD, isActive: false,
    firstName: r.athleteFirstName, lastName: r.athleteLastName, birthDate: r.birthDate, sports: r.sport ? [r.sport] : [],
    isMinor: isMinorAge(r.birthDate), coppaStatus: isUnder13(r.birthDate) ? "pending_consent" : "not_applicable",
    ...(byParent ? { emails: [`${username}@temp.local`], parentEmail: r.contactEmail } : { emails: [r.contactEmail!], phoneNumbers: r.contactPhone ? [r.contactPhone] : [] }),
  } as Parameters<typeof storage.createUser>[0], tx);
  await storage.addUserToOrganization(id, r.organizationId, "athlete", tx);
  if (byParent) await tx.insert(parentAthleteLinks).values({ parentEmail: r.contactEmail!, athleteUserId: id, organizationId: r.organizationId });
  const paused = { pausedAt: new Date(), pausedBy: actorId };
  const [settings] = await tx.insert(sessionAthleteSettings).values({ organizationId: r.organizationId, athleteId: id, ...paused }).returning({ id: sessionAthleteSettings.id });
  await record(tx, { organizationId: r.organizationId, entityType: "athlete_settings", entityId: settings.id, athleteId: id, action: "paused",
    newValues: { ...paused, requestId: r.id, payment: r.payment }, actorId }); // the payment: for a refund when the account is deleted (evaluation-account-cleanup.ts)
  return id;
}

/** The parent, or the adult athlete, gets the usual invitation. Never throws: the booking is saved, and the coach can invite again from the profile. */
async function invite(r: RequestRow, athleteId: string, actorId: string): Promise<boolean> {
  try {
    const byParent = r.parentFirstName !== null;
    const organization = await storage.getOrganization(r.organizationId);
    const invitation = await storage.createInvitation({
      email: r.contactEmail!, organizationId: r.organizationId, role: byParent ? "parent" : "athlete", invitedBy: actorId, playerId: athleteId,
      firstName: byParent ? r.parentFirstName : r.athleteFirstName, lastName: byParent ? r.parentLastName : r.athleteLastName,
      expiresAt: new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000),
    });
    await storage.createAuditLog({ userId: actorId, action: "invitation_created", resourceType: "invitation", resourceId: invitation.id, details: JSON.stringify({ role: invitation.role, evaluationRequestId: r.id }) });
    const common = { organizationName: organization!.name, invitationLink: `${appUrl()}/accept-invitation?token=${invitation.token}`, expiryDays: INVITATION_DAYS };
    const athleteName = `${r.athleteFirstName} ${r.athleteLastName}`;
    const inviter = await storage.getUser(actorId);
    const sent = byParent
      ? await emailService.sendParentInvitation(r.contactEmail!, { ...common, parentName: `${r.parentFirstName} ${r.parentLastName}`, athleteName })
      : await emailService.sendInvitation(r.contactEmail!, { ...common, recipientName: athleteName, inviterName: inviter?.fullName ?? organization!.name, role: "athlete" });
    if (sent) await storage.updateInvitation(invitation.id, { emailSent: true, emailSentAt: new Date() });
    return sent;
  } catch (error) {
    console.error("Evaluation invitation failed:", r.id, error instanceof Error ? error.name : "unknown error");
    return false;
  }
}
