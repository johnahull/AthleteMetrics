/**
 * A family asks for an evaluation without an account (AM-FEAT-038): submit, confirm by email, cleanup.
 *
 * A request holds no place and makes no account. The emails go out directly, not through session_email_outbox, which
 * needs an athlete. The address may be someone else's, so no email or answer here names the athlete.
 */

import crypto from "crypto";
import { and, count, eq, gt, inArray, lte, ne, or, sql } from "drizzle-orm";
import { db } from "../db";
import { evaluationRequests, organizations, sessionBookings, sessionSettings, trainingSessions } from "@shared/schema";
import { EVALUATION_CONFIRM_HOURS, EVALUATION_MAX_LIVE, EVALUATION_MAX_UNCONFIRMED, type EvaluationRequestInput, type EvaluationRequestLinkView } from "@shared/evaluation-requests";
import { isAdultOn } from "@shared/session-athletes";
import { hashToken } from "../lib/token-hash";
import { organizationsWithSessions } from "../middleware/require-sessions-enabled";
import { emailService, type SessionEmailContent } from "./email-service";
import { lockSession, notFound, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { appUrl, sessionTimeText } from "./session-email-service";

const HOUR = 60 * 60 * 1000;
const KEEP_CLOSED = 30 * 24 * HOUR;
/** Stays under the provider's limit of 2 emails per second */
const PAUSE_MS = 500;
/** Confirmed, and not booked or closed */
const WAITING = ["requested", "awaiting_payment", "awaiting_consent"] as const;

const ago = (ms: number) => new Date(Date.now() - ms);
const linkExpired = (createdAt: Date) => createdAt <= ago(EVALUATION_CONFIRM_HOURS * HOUR);
const unavailable = () => new SessionRuleError(409, "This time is no longer available. Choose another one.", "unavailable");

// Emails

/** False when it was not sent. Never throws: the change it reports is already saved. The log has only the id, not the address or the content. */
async function send(to: string, content: SessionEmailContent, key: string): Promise<boolean> {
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

const footer = (organization: string) => `Sent for ${organization} by AthleteMetrics.`;
const whenText = (s: SessionRow) => sessionTimeText(s.startsAt, s.endsAt, s.timeZone);

const confirmEmail = (organization: string, session: SessionRow, token: string): SessionEmailContent => ({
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

const isFull = async (tx: Transaction | typeof db, { id, spots }: SessionRow) =>
  (await tx.select({ booked: count() }).from(sessionBookings).where(and(eq(sessionBookings.sessionId, id), eq(sessionBookings.status, "active"))))[0].booked >= spots;

/** Published, by request, ahead, with a free place, and on a public page that is on */
const canBeRequested = async (tx: Transaction | typeof db, session: SessionRow, publicPageEnabled: boolean) =>
  publicPageEnabled && session.status === "published" && session.bookingMode === "request" && session.startsAt > new Date() && !(await isFull(tx, session));

const isAdult = (birthDate: string, session: SessionRow) => isAdultOn({ birthDate, coachSetGroup: null }, session.sessionDate);

/** pat+1@ and pat+2@ reach one mailbox, so they share the limit */
const mailbox = (address: string | typeof evaluationRequests.contactEmail) => sql`regexp_replace(${address}, '[+][^@]*@', '@')`;

/** Saves the request and emails its confirm link. The caller answers the same whatever happens here, except for a refusal of the form or the time. */
export async function submitRequest({ relation, ...input }: EvaluationRequestInput): Promise<void> {
  const token = crypto.randomBytes(32).toString("hex");
  const saved = await db.transaction(async (tx) => {
    // Locked like lockSession, before the lock of the limits: the coach may be cancelling or changing the session
    const [slot] = await tx.select({ session: trainingSessions, organization: organizations.name, publicPageEnabled: sessionSettings.publicPageEnabled })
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
    if (adult !== (session.ageGroup === "adult")) throw new SessionRuleError(400, "This session is for a different age group.", "wrong_age_group");

    // One at a time per organization, so requests sent at once cannot pass the limits
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`evaluation-request:${session.organizationId}`}))`);
    const linkWorks = and(eq(evaluationRequests.status, "unconfirmed"), gt(evaluationRequests.createdAt, ago(EVALUATION_CONFIRM_HOURS * HOUR)));
    // Before the limit per address, so this answer says nothing about the address
    const [{ unconfirmed }] = await tx.select({ unconfirmed: count() }).from(evaluationRequests).where(and(eq(evaluationRequests.organizationId, session.organizationId), linkWorks));
    if (unconfirmed >= EVALUATION_MAX_UNCONFIRMED) throw new SessionRuleError(409, "Too many requests are waiting. Try again tomorrow, or contact the organization.", "too_many_requests");
    const [{ live }] = await tx.select({ live: count() }).from(evaluationRequests)
      .innerJoin(trainingSessions, eq(trainingSessions.id, evaluationRequests.sessionId))
      .where(and(
        eq(evaluationRequests.organizationId, session.organizationId), sql`${mailbox(evaluationRequests.contactEmail)} = ${mailbox(input.contactEmail)}`, gt(trainingSessions.startsAt, new Date()),
        or(inArray(evaluationRequests.status, [...WAITING]), linkWorks),
      ));
    if (live >= EVALUATION_MAX_LIVE) return undefined; // not said: it would tell that the address is in use
    const [row] = await tx.insert(evaluationRequests).values({ ...input, organizationId: session.organizationId, confirmTokenHash: hashToken(token), createdAt: new Date() })
      .returning({ id: evaluationRequests.id });
    return { id: row.id, session, organization };
  });
  // Not awaited: the time to answer would tell whether an email went out
  if (saved) void sendConfirmLink(saved.id, input.contactEmail, confirmEmail(saved.organization, saved.session, token));
}

/** The other requests of this family for the same athlete and session. The newest answers count. */
const sameAthleteAndSession = ({ id, sessionId, contactEmail, athleteFirstName, birthDate }: typeof evaluationRequests.$inferSelect) => and(
  eq(evaluationRequests.sessionId, sessionId), eq(evaluationRequests.contactEmail, contactEmail), ne(evaluationRequests.id, id),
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
    .where(and(eq(evaluationRequests.confirmTokenHash, hashToken(token)), inArray(organizations.id, organizationsWithSessions())));
  if (!row) throw notFound();
  const { status, createdAt } = row.request;
  if (status === "declined" || status === "expired" || (status === "unconfirmed" && linkExpired(createdAt))) throw notFound();
  if (status === "unconfirmed" && (await tx.select({ id: evaluationRequests.id }).from(evaluationRequests)
    .where(and(sameAthleteAndSession(row.request), gt(evaluationRequests.createdAt, createdAt))).limit(1)).length > 0) throw notFound();
  return row;
}
type LinkedRequest = Awaited<ReturnType<typeof requestOf>>;

/** The coach may have booked someone or changed the session since the request */
async function requireAvailable(tx: Transaction | typeof db, { request, session, publicPageEnabled }: LinkedRequest) {
  if (!(await canBeRequested(tx, session, publicPageEnabled)) || isAdult(request.birthDate, session) !== (session.ageGroup === "adult")) throw unavailable();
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
  if (first) void send(row.request.contactEmail, nextStepEmail(view), `evalreq-next:${row.request.id}`);
  return view;
}

// The coach changes the session. The caller holds its lock, so no request can be confirmed meanwhile.

export async function hasWaitingRequests(tx: Transaction, sessionId: string): Promise<boolean> {
  return (await tx.select({ id: evaluationRequests.id }).from(evaluationRequests)
    .where(and(eq(evaluationRequests.sessionId, sessionId), inArray(evaluationRequests.status, [...WAITING]))).limit(1)).length > 0;
}

type Declined = { id: string; contactEmail: string };

/** The session is cancelled. Returns the requests whose families must be told; unconfirmed ones are deleted, their address is not proven. */
export async function declineRequests(tx: Transaction, sessionId: string): Promise<Declined[]> {
  const now = new Date();
  await tx.delete(evaluationRequests).where(and(eq(evaluationRequests.sessionId, sessionId), eq(evaluationRequests.status, "unconfirmed")));
  return tx.update(evaluationRequests).set({ status: "declined", closedAt: now, updatedAt: now })
    .where(and(eq(evaluationRequests.sessionId, sessionId), inArray(evaluationRequests.status, [...WAITING])))
    .returning({ id: evaluationRequests.id, contactEmail: evaluationRequests.contactEmail });
}

/** After the commit, and not awaited by the coach's request */
export async function sendCancelledEmails(sessionId: string, declined: Declined[], note?: string | null): Promise<void> {
  if (declined.length === 0) return;
  try {
    const [{ session, organization, slug }] = await db.select({ session: trainingSessions, organization: organizations.name, slug: sessionSettings.publicSlug })
      .from(trainingSessions)
      .innerJoin(organizations, eq(organizations.id, trainingSessions.organizationId))
      .innerJoin(sessionSettings, eq(sessionSettings.organizationId, organizations.id))
      .where(eq(trainingSessions.id, sessionId));
    const content: SessionEmailContent = {
      subject: `Evaluation cancelled: ${organization}`,
      lines: [
        `${organization} cancelled the evaluation you requested.`,
        `${session.name}: ${whenText(session)}`,
        ...(note ? [`From the coach: ${note}`] : []),
        ...(slug ? [{ label: "See other times", url: `${appUrl()}/schedule/${slug}` }] : []),
        footer(organization),
      ],
    };
    for (const [i, { id, contactEmail }] of declined.entries()) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      await send(contactEmail, content, `evalreq-cancelled:${id}`);
    }
  } catch (error) {
    console.error("Evaluation cancel emails failed:", sessionId, error instanceof Error ? error.name : "unknown error");
  }
}

// Cleanup

export async function cleanUpEvaluationRequests(): Promise<void> {
  const now = new Date();
  await db.delete(evaluationRequests).where(and(eq(evaluationRequests.status, "unconfirmed"), lte(evaluationRequests.createdAt, ago(EVALUATION_CONFIRM_HOURS * HOUR))));
  await db.update(evaluationRequests).set({ status: "expired", closedAt: now, updatedAt: now }).where(and(
    inArray(evaluationRequests.status, [...WAITING]),
    inArray(evaluationRequests.sessionId, db.select({ id: trainingSessions.id }).from(trainingSessions).where(lte(trainingSessions.startsAt, now))),
  ));
  // Only declined and expired requests have closed_at
  await db.delete(evaluationRequests).where(lte(evaluationRequests.closedAt, ago(KEEP_CLOSED)));
}
