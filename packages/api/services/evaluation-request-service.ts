/**
 * A family asks for an evaluation without an account (AM-FEAT-038): submit, confirm by email, decline, cleanup. The
 * coach's side is in evaluation-approval-service.ts.
 *
 * A request holds no place until the coach approves it, and makes no account. The emails go out directly, not through session_email_outbox, which
 * needs an athlete. The address may be someone else's, so no email or answer here names the athlete.
 */

import crypto from "crypto";
import { and, count, eq, exists, gt, inArray, isNotNull, isNull, lte, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { evaluationRefundChecks, evaluationRequests, organizations, parentalConsents, sessionSettings, trainingSessions, users } from "@shared/schema";
import { EVALUATION_CONFIRM_HOURS, EVALUATION_INVITE_HOURS, EVALUATION_MAX_LIVE, EVALUATION_MAX_UNCONFIRMED, EVALUATION_REFUND_DAYS, type EvaluationRequestInput, type EvaluationRequestLinkView } from "@shared/evaluation-requests";
import { isAdultOn } from "@shared/session-athletes";
import { fitsLevels } from "@shared/session-bookings";
import { hashToken } from "../lib/token-hash";
import { organizationsWithSessions } from "../middleware/require-sessions-enabled";
import { emailService, type SessionEmailContent } from "./email-service";
import { deleteUnconsentedAccounts } from "./evaluation-account-cleanup";
import { holdsPlace, isSessionFull, lockSession, notFound, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { appUrl, coachAddresses, sessionTimeText } from "./session-email-service";
import { firstVerifiedAddress } from "./verified-address";

const HOUR = 60 * 60 * 1000;
const KEEP_CLOSED = 30 * 24 * HOUR;
/** After the link of an invitation ended. The coach typed the child's name and birth date, and the parent agreed to nothing. */
const KEEP_UNANSWERED = 7 * 24 * HOUR;
/** Stays under the provider's limit of 2 emails per second */
const PAUSE_MS = 500;
/** Confirmed, not booked or closed, and its time to pay or to get consent is not over */
const waiting = () => or(eq(evaluationRequests.status, "requested"), holdsPlace("evaluation_requests"));

/** A coach's invitation that nobody accepted yet. It holds no place, and its email promises this time. */
export const openInvitation = () => and(eq(evaluationRequests.status, "invited"), gt(evaluationRequests.createdAt, ago(EVALUATION_INVITE_HOURS * HOUR)));
/** Also those whose time to pay or to get consent is over: the coach can still book them while a place is free */
const open = () => inArray(evaluationRequests.status, ["requested", "awaiting_payment", "awaiting_consent"]);

const ago = (ms: number) => new Date(Date.now() - ms);
const linkExpired = (createdAt: Date) => createdAt <= ago(EVALUATION_CONFIRM_HOURS * HOUR);
const unavailable = () => new SessionRuleError(409, "This time is no longer available. Choose another one.", "unavailable");

// Emails

const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

/** One after the other */
export async function sendAll(mails: Array<{ to: string; content: SessionEmailContent; key: string }>): Promise<void> {
  for (const [i, { to, content, key }] of mails.entries()) {
    if (i > 0) await pause();
    await send(to, content, key);
  }
}

/** False when it was not sent. Never throws: the change it reports is already saved. The log has only the id, not the address or the content. */
export async function send(to: string, content: SessionEmailContent, key: string): Promise<boolean> {
  // shortcut: one try, so a provider outage loses the email; queue them when session_email_outbox can hold an email without an athlete
  try {
    if (await emailService.sendSessionEmail(to, content, key)) return true;
    console.error("Evaluation request email not accepted:", key);
  } catch (error) {
    console.error("Evaluation request email failed:", key, error instanceof Error ? error.name : "unknown error");
  }
  return false;
}

/** Without its email nobody can confirm the request, so it must not use up the limits */
async function sendConfirmLink(id: string, to: string, content: SessionEmailContent): Promise<void> {
  if (await send(to, content, `evalreq-confirm:${id}`)) return;
  try {
    await db.delete(evaluationRequests).where(and(eq(evaluationRequests.id, id), eq(evaluationRequests.status, "unconfirmed")));
  } catch (error) {
    console.error("Evaluation request without an email not deleted:", id, error instanceof Error ? error.name : "unknown error");
  }
}

export const footer = (organization: string) => `Sent for ${organization} by AthleteMetrics.`;
export const whenText = (s: SessionRow) => sessionTimeText(s.startsAt, s.endsAt, s.timeZone);

const confirmEmail = (organization: string, session: SessionRow, token: string): SessionEmailContent => ({
  organizationName: organization,
  subject: `Confirm your evaluation request: ${organization}`,
  lines: [
    `Someone used this email address to request an evaluation with ${organization}.`,
    `${session.name}: ${whenText(session)}`,
    `Confirm it within ${EVALUATION_CONFIRM_HOURS} hours. Until then, the coach does not get the request.`,
    { label: "Confirm the request", url: `${appUrl()}/confirm-request?token=${token}` },
    "Not you? Ignore this email, and the request is deleted.",
    footer(organization),
  ],
});

const nextStepEmail = ({ organization, session, when, next }: EvaluationRequestLinkView): SessionEmailContent => ({
  organizationName: organization,
  subject: `Your evaluation request: ${organization}`,
  lines: [
    `${organization} has your evaluation request. It is not booked yet: the coach answers first.`,
    `${session}: ${when}`,
    ...(next?.message?.split(/\n+/) ?? []),
    ...(next?.url ? [{ label: "Next step", url: next.url }] : []),
    footer(organization),
  ],
});

// Submit and confirm

/** Published, by request, ahead, with a free place, and on a public page that is on */
const canBeRequested = async (tx: Transaction | typeof db, session: SessionRow, publicPageEnabled: boolean) =>
  publicPageEnabled && session.status === "published" && session.bookingMode === "request" && session.startsAt > new Date() && !(await isSessionFull(tx, session.id));

export const isAdult = (birthDate: string, session: SessionRow) => isAdultOn({ birthDate, coachSetGroup: null }, session.sessionDate);

export const fitsByAge = (birthDate: string, session: SessionRow) => fitsLevels({ birthDate, coachSetGroup: null }, session);

/** pat+1@ and pat+2@ reach one mailbox, so they share the limit */
export const mailbox = (address: string | typeof evaluationRequests.contactEmail) => sql`regexp_replace(${address}, '[+][^@]*@', '@')`;

/** One at a time per organization, so requests sent at once cannot pass the limits */
export const lockLimits = (tx: Transaction, organizationId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`evaluation-request:${organizationId}`}))`);

/** Saves the request and emails its confirm link. The caller answers the same whatever happens here, except for a refusal of the form or the time. */
export async function submitRequest({ relation, ...input }: EvaluationRequestInput): Promise<void> {
  const token = crypto.randomBytes(32).toString("hex");
  const saved = await db.transaction(async (tx) => {
    // Locked like lockSession, before the lock of the limits: the coach may be cancelling or changing the session
    const [slot] = await tx.select({ session: trainingSessions, organization: organizations.name, publicPageEnabled: sessionSettings.publicPageEnabled, asksInjury: sessionSettings.evaluationAsksInjury })
      .from(trainingSessions)
      .innerJoin(organizations, eq(organizations.id, trainingSessions.organizationId))
      .innerJoin(sessionSettings, eq(sessionSettings.organizationId, organizations.id))
      .where(and(eq(trainingSessions.id, input.sessionId), inArray(organizations.id, organizationsWithSessions())))
      .for("no key update", { of: trainingSessions });
    if (!slot || !(await canBeRequested(tx, slot.session, slot.publicPageEnabled))) throw unavailable();
    const { session, organization } = slot;

    const adult = isAdult(input.birthDate, session);
    if (relation === "self" && !adult) throw new SessionRuleError(400, "An athlete under 18 needs a parent or guardian to send the request.", "needs_parent");
    if (relation === "parent" && adult) throw new SessionRuleError(400, "An athlete who is 18 or over sends their own request.", "not_a_minor");
    if (!fitsByAge(input.birthDate, session)) throw new SessionRuleError(400, "This session is for a different level.", "wrong_level");

    if (slot.asksInjury && !input.injuryAnswer) throw new SessionRuleError(400, "Answer the question about injuries. If you do not see it, reload the page.", "needs_injury_answer");
    const injuryAnswer = slot.asksInjury ? input.injuryAnswer : null;

    await lockLimits(tx, session.organizationId);
    const linkWorks = and(eq(evaluationRequests.status, "unconfirmed"), gt(evaluationRequests.createdAt, ago(EVALUATION_CONFIRM_HOURS * HOUR)));
    // Before the limit per address, so this answer says nothing about the address
    const [{ unconfirmed }] = await tx.select({ unconfirmed: count() }).from(evaluationRequests).where(and(eq(evaluationRequests.organizationId, session.organizationId), linkWorks));
    if (unconfirmed >= EVALUATION_MAX_UNCONFIRMED) throw new SessionRuleError(409, "Too many requests are waiting. Try again tomorrow, or contact the organization.", "too_many_requests");
    const [{ live }] = await tx.select({ live: count() }).from(evaluationRequests)
      .innerJoin(trainingSessions, eq(trainingSessions.id, evaluationRequests.sessionId))
      .where(and(
        eq(evaluationRequests.organizationId, session.organizationId), sql`${mailbox(evaluationRequests.contactEmail)} = ${mailbox(input.contactEmail)}`, gt(trainingSessions.startsAt, new Date()),
        or(waiting(), linkWorks),
      ));
    if (live >= EVALUATION_MAX_LIVE) return undefined; // not said: it would tell that the address is in use
    const [row] = await tx.insert(evaluationRequests).values({ ...input, injuryAnswer, organizationId: session.organizationId, confirmTokenHash: hashToken(token), createdAt: new Date() })
      .returning({ id: evaluationRequests.id });
    return { id: row.id, session, organization };
  });
  // Not awaited: the time to answer would tell whether an email went out
  if (saved) void sendConfirmLink(saved.id, input.contactEmail, confirmEmail(saved.organization, saved.session, token));
}

/** The same child of the same family in this organization, in any session. "pat+soccer@" is the same family as "pat@". */
export const sameAthlete = ({ id, organizationId, contactEmail, athleteFirstName, birthDate }: typeof evaluationRequests.$inferSelect) => and(
  eq(evaluationRequests.organizationId, organizationId), sql`${mailbox(evaluationRequests.contactEmail)} = ${mailbox(contactEmail!)}`, ne(evaluationRequests.id, id),
  sql`lower(${evaluationRequests.athleteFirstName}) = lower(${athleteFirstName})`, eq(evaluationRequests.birthDate, birthDate),
);

/** The other requests of this family for the same athlete and session. The newest answers count. */
export const sameAthleteAndSession = ({ id, sessionId, contactEmail, athleteFirstName, birthDate }: Pick<typeof evaluationRequests.$inferSelect, "id" | "sessionId" | "contactEmail" | "athleteFirstName" | "birthDate">) => and(
  eq(evaluationRequests.sessionId, sessionId), eq(evaluationRequests.contactEmail, contactEmail!), ne(evaluationRequests.id, id),
  sql`lower(${evaluationRequests.athleteFirstName}) = lower(${athleteFirstName})`, eq(evaluationRequests.birthDate, birthDate),
);

/** The request of a confirm link that still works, or 404. The link of a request that has a newer one does not. */
async function requestOf(tx: Transaction | typeof db, token: string) {
  const [row] = await tx.select({
    request: evaluationRequests, session: trainingSessions, organization: organizations.name, publicPageEnabled: sessionSettings.publicPageEnabled,
    message: sessionSettings.messageAfterRequest, url: sessionSettings.afterRequestUrl,
  })
    .from(evaluationRequests)
    .innerJoin(trainingSessions, eq(trainingSessions.id, evaluationRequests.sessionId))
    .innerJoin(organizations, eq(organizations.id, evaluationRequests.organizationId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, organizations.id))
    // The link of an invitation works only on its own page
    .where(and(eq(evaluationRequests.confirmTokenHash, hashToken(token)), eq(evaluationRequests.invitation, false), inArray(organizations.id, organizationsWithSessions())));
  if (!row) throw notFound();
  const { status, createdAt, holdUntil } = row.request;
  if (status === "declined" || status === "expired" || (holdUntil && holdUntil <= new Date()) || (status === "unconfirmed" && linkExpired(createdAt))) throw notFound();
  if (status === "unconfirmed" && (await tx.select({ id: evaluationRequests.id }).from(evaluationRequests)
    .where(and(sameAthleteAndSession(row.request), gt(evaluationRequests.createdAt, createdAt))).limit(1)).length > 0) throw notFound();
  return row;
}
type LinkedRequest = Awaited<ReturnType<typeof requestOf>>;

/** The coach may have booked someone or changed the session since the request */
async function requireAvailable(tx: Transaction | typeof db, { request, session, publicPageEnabled }: LinkedRequest) {
  if (!(await canBeRequested(tx, session, publicPageEnabled)) || !fitsByAge(request.birthDate, session)) throw unavailable();
}

const linkView = ({ session, organization, message, url }: LinkedRequest, confirmed: boolean): EvaluationRequestLinkView =>
  ({ confirmed, organization, session: session.name, when: whenText(session), next: confirmed ? { message, url } : null });

/** Changes nothing, so a mail scanner that opens the link confirms nothing */
export async function lookUpRequest(token: string): Promise<EvaluationRequestLinkView> {
  const row = await requestOf(db, token);
  const confirmed = row.request.status !== "unconfirmed";
  if (!confirmed) await requireAvailable(db, row);
  return linkView(row, confirmed);
}

/** Confirming again gives the same answer and sends nothing */
export async function confirmRequest(token: string): Promise<EvaluationRequestLinkView> {
  const { sessionId } = (await requestOf(db, token)).request;
  const { row, first } = await db.transaction(async (tx) => {
    await lockSession(tx, sessionId);
    const row = await requestOf(tx, token);
    const { id, status } = row.request;
    if (status !== "unconfirmed") return { row, first: false };
    await requireAvailable(tx, row);
    const now = new Date();
    // The earlier ones go. "<=": a newer one sent since the check above stays, and its link works
    await tx.delete(evaluationRequests).where(and(
      sameAthleteAndSession(row.request), lte(evaluationRequests.createdAt, row.request.createdAt), inArray(evaluationRequests.status, ["unconfirmed", "requested"]),
    ));
    await tx.update(evaluationRequests).set({ status: "requested", confirmedAt: now, updatedAt: now }).where(eq(evaluationRequests.id, id));
    return { row, first: true };
  });
  const view = linkView(row, true);
  if (first) void tellFamilyAndCoaches(row, view);
  return view;
}

async function tellFamilyAndCoaches(row: LinkedRequest, view: EvaluationRequestLinkView): Promise<void> {
  await send(row.request.contactEmail!, nextStepEmail(view), `evalreq-next:${row.request.id}`);
  await tellCoaches(row, "New evaluation request", "A family requested an evaluation and waits for your answer.");
}

/** The coaches get no name and no answer: an inbox is no place for them */
export async function tellCoaches({ request, session, organization }: Pick<LinkedRequest, "request" | "session" | "organization">, title: string, line: string): Promise<void> {
  const content: SessionEmailContent = {
    organizationName: organization,
    subject: `${title}: ${session.name}`,
    lines: [
      line,
      `${session.name}: ${whenText(session)}`,
      { label: "See the requests", url: `${appUrl()}/sessions/requests` },
      footer(organization),
    ],
  };
  const mails: Parameters<typeof sendAll>[0] = [];
  try {
    for (const { id, emails } of await coachAddresses(db, session.organizationId)) {
      const to = await firstVerifiedAddress(emails, { userId: id });
      if (to) mails.push({ to, content, key: `evalreq-coach:${request.id}:${id}` });
    }
  } catch (error) {
    console.error("Evaluation request: no coach could be told:", request.id, error instanceof Error ? error.name : "unknown error");
  }
  if (mails.length > 0) await pause();
  await sendAll(mails);
}

// The coach changes the session. The caller holds its lock, so no request can be confirmed meanwhile.

export async function hasWaitingRequests(tx: Transaction, sessionId: string): Promise<boolean> {
  return (await tx.select({ id: evaluationRequests.id }).from(evaluationRequests).where(and(eq(evaluationRequests.sessionId, sessionId), or(waiting(), openInvitation()))).limit(1)).length > 0;
}

type Declined = { id: string; contactEmail: string };
export interface DeclinedRequests { sessionId: string; declined: Declined[] }
/** Only a booked request can lack it (a database CHECK) */
const contactEmail = sql<string>`${evaluationRequests.contactEmail}`;

/** The caller holds the session and tells the families that are returned */
export function decline(tx: Transaction, which: SQL | undefined): Promise<Declined[]> {
  const now = new Date();
  return tx.update(evaluationRequests).set({ status: "declined", holdUntil: null, closedAt: now, updatedAt: now }).where(and(which, open()))
    .returning({ id: evaluationRequests.id, contactEmail });
}

/** The link stops working, and nobody is told. The row stays until the link would have ended, for the limit of emails to one mailbox. */
export async function withdrawInvitations(tx: Transaction, which: SQL): Promise<void> {
  const now = new Date();
  await tx.update(evaluationRequests).set({ status: "declined", closedAt: now, updatedAt: now }).where(and(which, eq(evaluationRequests.status, "invited")));
}

/** The session is cancelled. Unconfirmed requests and open invitations end without an email: their address is not proven. */
export async function declineRequests(tx: Transaction, sessionId: string): Promise<Declined[]> {
  await tx.delete(evaluationRequests).where(and(eq(evaluationRequests.sessionId, sessionId), eq(evaluationRequests.status, "unconfirmed")));
  await withdrawInvitations(tx, eq(evaluationRequests.sessionId, sessionId));
  return decline(tx, eq(evaluationRequests.sessionId, sessionId));
}

/** The session with what its emails need from the organization */
export async function slotOf(sessionId: string) {
  const [row] = await db.select({ session: trainingSessions, organization: organizations.name, settings: sessionSettings })
    .from(trainingSessions)
    .innerJoin(organizations, eq(organizations.id, trainingSessions.organizationId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, organizations.id))
    .where(eq(trainingSessions.id, sessionId));
  return row;
}

/** After the commit, and not awaited by the coach's request. cancelled: the whole session, with the coach's line; otherwise the coach declined the request. */
export async function sendDeclinedEmails(requests: DeclinedRequests[], cancelled?: { note?: string | null }): Promise<void> {
  const mails: Parameters<typeof sendAll>[0] = [];
  for (const r of requests) if (r.declined.length > 0) mails.push(...await declinedMails(r, cancelled));
  await sendAll(mails);
}

async function declinedMails({ sessionId, declined }: DeclinedRequests, cancelled?: { note?: string | null }): Promise<Parameters<typeof sendAll>[0]> {
  try {
    const { session, organization, settings } = await slotOf(sessionId);
    const content: SessionEmailContent = {
      organizationName: organization,
      subject: `${cancelled ? "Evaluation cancelled" : "Your evaluation request"}: ${organization}`,
      lines: [
        cancelled ? `${organization} cancelled the evaluation you requested.` : `${organization} cannot offer you the evaluation time you requested.`,
        `${session.name}: ${whenText(session)}`,
        ...(cancelled?.note ? [`From the coach: ${cancelled.note}`] : []),
        ...(settings.publicPageEnabled && settings.publicSlug ? [{ label: "See other times", url: `${appUrl()}/schedule/${settings.publicSlug}` }] : []),
        footer(organization),
      ],
    };
    return declined.map(({ id, contactEmail }) => ({ to: contactEmail, content, key: `evalreq-${cancelled ? "cancelled" : "declined"}:${id}` }));
  } catch (error) {
    console.error("Evaluation decline emails failed:", sessionId, error instanceof Error ? error.name : "unknown error");
    return [];
  }
}

/** The approved requests that hold a place there. The booked families have a booking, and get the email about that. */
export const requestsHeldAt = (tx: Transaction, locationId: string) =>
  tx.select({ id: evaluationRequests.id, contactEmail, session: trainingSessions, organization: organizations.name })
    .from(evaluationRequests)
    .innerJoin(trainingSessions, eq(trainingSessions.id, evaluationRequests.sessionId))
    .innerJoin(organizations, eq(organizations.id, evaluationRequests.organizationId))
    .where(and(eq(trainingSessions.locationId, locationId), holdsPlace("evaluation_requests")));

/** After the commit. Without the address, like every email before the booking. */
export const sendPlaceChangedEmails = (requests: Awaited<ReturnType<typeof requestsHeldAt>>, version: string) =>
  sendAll(requests.map(({ id, contactEmail, session, organization }) => ({
    to: contactEmail, key: `evalreq-place:${id}:${version}`, content: {
      organizationName: organization,
      subject: `New place for your evaluation: ${organization}`,
      lines: [
        `${organization} changed the address or the map link of the place for your evaluation. An earlier one may be wrong now.`,
        `${session.name}: ${whenText(session)}`,
        "You get the new one by email when the evaluation is booked.",
        footer(organization),
      ],
    },
  })));

// Cleanup

/** Nothing waits for this job: what has run out counts as over by the clock */
export async function cleanUpEvaluationRequests(): Promise<void> {
  const now = new Date();
  const ofSessionsBefore = (at: Date) => inArray(evaluationRequests.sessionId, db.select({ id: trainingSessions.id }).from(trainingSessions).where(lte(trainingSessions.startsAt, at)));
  await db.delete(evaluationRequests).where(and(eq(evaluationRequests.status, "unconfirmed"), lte(evaluationRequests.createdAt, ago(EVALUATION_CONFIRM_HOURS * HOUR))));
  // Refused, or without a consent link that still works: nothing more can come
  const noConsentPossible = and(
    exists(db.select({ id: users.id }).from(users).where(and(eq(users.id, evaluationRequests.athleteId), inArray(users.coppaStatus, ["pending_consent", "consent_revoked"])))),
    notExists(db.select({ id: parentalConsents.id }).from(parentalConsents)
      .where(and(eq(parentalConsents.athleteUserId, evaluationRequests.athleteId), eq(parentalConsents.status, "pending"), gt(parentalConsents.expiresAt, now)))),
  );
  await db.update(evaluationRequests).set({ status: "expired", holdUntil: null, closedAt: now, updatedAt: now })
    .where(and(open(), or(ofSessionsBefore(now), and(eq(evaluationRequests.status, "awaiting_consent"), lte(evaluationRequests.holdUntil, now), noConsentPossible))));
  await db.delete(evaluationRequests).where(and(
    eq(evaluationRequests.status, "invited"), or(lte(evaluationRequests.createdAt, ago(EVALUATION_INVITE_HOURS * HOUR + KEEP_UNANSWERED)), ofSessionsBefore(ago(KEEP_UNANSWERED))),
  ));
  // Withdrawn: no longer counted
  await db.delete(evaluationRequests).where(and(eq(evaluationRequests.status, "declined"), isNull(evaluationRequests.confirmedAt), lte(evaluationRequests.createdAt, ago(EVALUATION_INVITE_HOURS * HOUR))));
  // Only declined and expired requests have closed_at
  await db.delete(evaluationRequests).where(lte(evaluationRequests.closedAt, ago(KEEP_CLOSED)));
  // The athlete's profile has what is still needed. Its address then needs another proof (verified-address.ts).
  await db.update(evaluationRequests)
    .set({ contactEmail: null, contactPhone: null, parentFirstName: null, parentLastName: null, injuryAnswer: null, updatedAt: now })
    .where(and(eq(evaluationRequests.status, "booked"), isNotNull(evaluationRequests.contactEmail), ofSessionsBefore(ago(KEEP_CLOSED))));
  await db.delete(evaluationRefundChecks).where(lte(evaluationRefundChecks.markedAt, ago(EVALUATION_REFUND_DAYS * 24 * HOUR)));
  await deleteUnconsentedAccounts();
}
