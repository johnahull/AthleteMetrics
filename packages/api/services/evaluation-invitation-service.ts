/**
 * A coach invites a family to an evaluation slot (AM-FEAT-038, Q10): invite, and the family accepts with the emailed link.
 *
 * An invitation is a row of evaluation_requests with status "invited" and the flag invitation. It makes no account and
 * holds no place. Accepting it does what an approval does (evaluation-approval-service.ts), and with nothing to pay also
 * what "waived" does, recorded as the coach who invited. The coach books instead when a member may be the same athlete, or
 * when the family said in a request of their own that the athlete is or may be injured.
 * Nobody learns whether an address has an account.
 */

import crypto from "crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db } from "../db";
import { evaluationRequests, organizations, sessionSettings, sessionBookings, trainingSessions, userOrganizations, users } from "@shared/schema";
import { EVALUATION_INVITE_HOURS, EVALUATION_MAX_INVITED, EVALUATION_MAX_LIVE, type EvaluationInvitationInput, type EvaluationInvitationView } from "@shared/evaluation-requests";
import { hashToken } from "../lib/token-hash";
import { organizationsWithSessions } from "../middleware/require-sessions-enabled";
import { complete, findMatches, invitationEnds, recordAnswer, sendApprovedEmail, takePlace, tellNewAthlete, type Client, type RequestRow } from "./evaluation-approval-service";
import { fitsByAge, footer, isAdult, lockLimits, mailbox, openInvitation, sameAthlete, sameAthleteAndSession, send, sendDeclinedEmails, type DeclinedRequests, slotOf, tellCoaches, whenText } from "./evaluation-request-service";
import { isSessionFull, lockSession, notFound, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { appUrl, momentText } from "./session-email-service";

const isOpen = (session: SessionRow) => session.status === "published" && session.bookingMode === "request" && session.startsAt > new Date();
const unavailable = () => new SessionRuleError(409, "This time is no longer available. Contact the organization for another one.", "unavailable");

const matchesOf = async (tx: Transaction, { id, organizationId }: RequestRow) => (await findMatches(organizationId, tx)).filter((m) => m.requestId === id);

// Invite

export async function inviteFamily(sessionId: string, actorId: string, { relation, payment, newAthlete, wrongLevel, ...family }: EvaluationInvitationInput): Promise<void> {
  const token = crypto.randomBytes(32).toString("hex");
  // Before the invitation is saved: after it, only the email can fail, and then the invitation goes again
  const slot = await slotOf(sessionId);
  if (!slot) throw notFound();
  const { organization } = slot;
  const { session, request } = await db.transaction(async (tx) => {
    const session = await lockSession(tx, sessionId);
    if (!isOpen(session)) throw new SessionRuleError(409, "This session does not take evaluation requests.", "unavailable");
    if (await isSessionFull(tx, sessionId)) throw new SessionRuleError(409, "This session is full.", "full");
    const adult = isAdult(family.birthDate, session);
    if (relation === "self" && !adult) throw new SessionRuleError(400, "The athlete is under 18 on that date, so invite a parent or guardian.", "needs_parent");
    if (relation === "parent" && adult) throw new SessionRuleError(400, "The athlete is 18 or over on that date, so invite the athlete.", "not_a_minor");
    const fits = fitsByAge(family.birthDate, session);
    if (!fits && !wrongLevel) throw new SessionRuleError(409, "The athlete fits none of the levels of this session on that date.", "wrong_level");

    await lockLimits(tx, session.organizationId);
    const open = and(eq(evaluationRequests.organizationId, session.organizationId), openInvitation());
    // Of the mailbox also the withdrawn ones: each one was an email. Not those accepted: the family wants them.
    const [{ all, ofMailbox }] = await tx.select({
      all: sql<number>`count(*) FILTER (WHERE ${evaluationRequests.status} = 'invited')`.mapWith(Number),
      ofMailbox: sql<number>`count(*) FILTER (WHERE ${mailbox(evaluationRequests.contactEmail)} = ${mailbox(family.contactEmail)})`.mapWith(Number),
    }).from(evaluationRequests).where(and(
      eq(evaluationRequests.organizationId, session.organizationId), eq(evaluationRequests.invitation, true), isNull(evaluationRequests.confirmedAt),
      gt(evaluationRequests.createdAt, new Date(Date.now() - EVALUATION_INVITE_HOURS * 60 * 60 * 1000)),
    ));
    const values = { ...family, sessionId, organizationId: session.organizationId, status: "invited" as const, invitation: true, invitedBy: actorId, payment: payment === "waived" ? payment : null, confirmTokenHash: hashToken(token), createdAt: new Date() };
    if ((await tx.select({ id: evaluationRequests.id }).from(evaluationRequests).where(and(open, sameAthleteAndSession({ ...values, id: "" }))).limit(1)).length > 0) {
      throw new SessionRuleError(409, "This athlete is already invited to this session. Withdraw that invitation first to send a new one.", "already_invited");
    }
    // A second acceptance would take a second place. Not in SQL: now() is not the clock the holds were set with.
    const holding = await tx.select({ id: evaluationRequests.id }).from(evaluationRequests)
      .leftJoin(sessionBookings, and(eq(sessionBookings.sessionId, evaluationRequests.sessionId), eq(sessionBookings.athleteId, evaluationRequests.athleteId), eq(sessionBookings.status, "active")))
      .where(and(
        sameAthleteAndSession({ ...values, id: "" }),
        or(gt(evaluationRequests.holdUntil, new Date()), and(eq(evaluationRequests.status, "booked"), isNotNull(sessionBookings.id))),
      )).limit(1);
    if (holding.length > 0) throw new SessionRuleError(409, "This athlete already has a place in this session.", "has_place");
    if (ofMailbox >= EVALUATION_MAX_LIVE) throw new SessionRuleError(409, `This address got ${EVALUATION_MAX_LIVE} invitations in the last ${EVALUATION_INVITE_HOURS} hours already.`, "too_many_invitations");
    if (all >= EVALUATION_MAX_INVITED) throw new SessionRuleError(409, "Too many invitations are open. Withdraw some, or wait until families answer.", "too_many_invitations");

    const [request] = await tx.insert(evaluationRequests).values(values).returning();
    // Accepting books at once, so the coach decides now. With a payment, the coach decides when it is marked paid.
    if (payment === "waived") {
      const matches = await matchesOf(tx, request);
      if (matches.length > 0 && !newAthlete) {
        throw new SessionRuleError(409, "A member may be the same athlete. Add a member to the session yourself.", "maybe_member", { matches: matches.map((m) => m.name) });
      }
      await tx.update(evaluationRequests).set({ knownMatches: matches.map((m) => m.athleteId) }).where(eq(evaluationRequests.id, request.id));
    }
    await recordAnswer(tx, session, request.id, "evaluation_invited", actorId, fits ? {} : { wrongLevel: true });
    return { session, request };
  });
  const sent = await send(request.contactEmail!, {
    organizationName: organization,
    subject: `Invitation to an evaluation: ${organization}`,
    lines: [
      `${organization} invites you to an evaluation.`,
      `${session.name}: ${whenText(session)}`,
      `Accept until ${momentText(invitationEnds(request, session), session.timeZone)}. The time is not held for you before that.`,
      payment === "waived" ? "There is nothing to pay." : "You pay after you accept.",
      { label: "Accept the invitation", url: `${appUrl()}/accept-evaluation?token=${token}` },
      "Not you, or not interested? Ignore this email, and nothing happens.",
      footer(organization),
    ],
  }, `evalreq-invited:${request.id}`);
  if (sent) return;
  await db.delete(evaluationRequests).where(and(eq(evaluationRequests.id, request.id), eq(evaluationRequests.status, "invited")));
  throw new SessionRuleError(409, "The email could not be sent, so the family is not invited. Check the address and try again.", "not_sent");
}

// The link

/** The invitation of a link that still works, or 404 */
async function invitationOf(tx: Transaction | typeof db, token: string) {
  const [row] = await tx.select({
    request: evaluationRequests, session: trainingSessions, organization: organizations.name, message: sessionSettings.messageAfterApproval, url: sessionSettings.paymentUrl,
  })
    .from(evaluationRequests)
    .innerJoin(trainingSessions, eq(trainingSessions.id, evaluationRequests.sessionId))
    .innerJoin(organizations, eq(organizations.id, evaluationRequests.organizationId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, organizations.id))
    .where(and(eq(evaluationRequests.confirmTokenHash, hashToken(token)), eq(evaluationRequests.invitation, true), inArray(organizations.id, organizationsWithSessions())));
  if (!row) throw notFound();
  const { request, session } = row;
  // An accepted one stays after its hold: the coach can still book it
  const over = (request.status === "invited" ? invitationEnds(request, session) : session.startsAt) <= new Date();
  if (over || request.status === "declined" || request.status === "expired") throw notFound();
  if (session.status === "cancelled") throw unavailable();
  return row;
}
type Invitation = Awaited<ReturnType<typeof invitationOf>>;

/** A free place, and the coach who invited still has the right to: what the acceptance books is recorded as theirs */
async function requireOpen(tx: Transaction | typeof db, { request, session }: Pick<Invitation, "request" | "session">): Promise<string> {
  if (!isOpen(session) || !request.invitedBy || (await isSessionFull(tx, session.id))) throw unavailable();
  const [coach] = await tx.select({ id: users.id }).from(users)
    .leftJoin(userOrganizations, and(eq(userOrganizations.userId, users.id), eq(userOrganizations.organizationId, request.organizationId)))
    .where(and(
      eq(users.id, request.invitedBy), eq(users.isActive, true), isNull(users.deletedAt),
      or(eq(users.isSiteAdmin, true), inArray(userOrganizations.role, ["coach", "org_admin"])),
    )).limit(1);
  if (!coach) throw unavailable();
  return coach.id;
}

const viewOf = ({ request, session, organization, message, url }: Invitation): EvaluationInvitationView => {
  const status = request.status as EvaluationInvitationView["status"];
  const waived = request.payment === "waived";
  const ends = status === "invited" ? invitationEnds(request, session) : request.holdUntil;
  const until = ends && ends > new Date() ? ends : null;
  return {
    status, payment: waived ? "waived" : "link", organization, session: session.name, when: whenText(session),
    until: until && momentText(until, session.timeZone), next: status === "awaiting_payment" && !waived && until ? { message, url } : null,
  };
};

/** Changes nothing, so a mail scanner that opens the link accepts nothing */
export async function lookUpInvitation(token: string): Promise<EvaluationInvitationView> {
  const row = await invitationOf(db, token);
  if (row.request.status === "invited") await requireOpen(db, row);
  return viewOf(row);
}

/** Accepting again gives the same answer and sends nothing */
export async function acceptInvitation(token: string, client: Client): Promise<EvaluationInvitationView> {
  const { sessionId } = (await invitationOf(db, token)).request;
  const { row, after } = await db.transaction(async (tx) => {
    const session = await lockSession(tx, sessionId);
    const row = await invitationOf(tx, token);
    const { request } = row;
    if (request.status !== "invited") return { row, after: null };
    const actorId = await requireOpen(tx, { request, session });
    const injured = await injuredRequestOf(tx, request);
    // The family's own request for the same athlete goes, so it is not declined by email. What they confirmed in it stays: the injury answer.
    const own = (await tx.delete(evaluationRequests).where(and(sameAthleteAndSession(request), inArray(evaluationRequests.status, ["unconfirmed", "requested"]))).returning())
      .find((r) => r.status === "requested");
    const details = own ?? injured; // for this session first: the injured one may be older
    const answers = details && { contactPhone: details.contactPhone, sport: details.sport, injuryAnswer: (injured ?? details).injuryAnswer };
    if (answers) await tx.update(evaluationRequests).set(answers).where(eq(evaluationRequests.id, request.id));
    const { request: held, declined } = await takePlace(tx, session, { ...request, ...answers }, actorId);
    const completed = request.payment === "waived" && !needsCall(answers?.injuryAnswer) && !(await hasNewMatch(tx, request)) ? await complete(tx, session, held, actorId, { payment: "waived", athleteId: null }) : null;
    return { row: await invitationOf(tx, token), after: { actorId, held, declined, completed } };
  });
  if (!after) return viewOf(row);
  const emailed = after.completed ? await tellFamily(after.completed, after.actorId, client) : undefined;
  void tellOthers(row, after, emailed);
  return { ...viewOf(row), emailed };
}

const needsCall = (answer: RequestRow["injuryAnswer"] | undefined) => answer === "yes" || answer === "not_sure";

/**
 * The family's last confirmed request for this athlete with an injury answer, in any session, when that answer needs a call.
 * A "No" is not taken from another session: the coach still asks before this one.
 */
async function injuredRequestOf(tx: Transaction, request: RequestRow): Promise<RequestRow | undefined> {
  const [last] = await tx.select().from(evaluationRequests)
    .where(and(sameAthlete(request), isNotNull(evaluationRequests.confirmedAt), isNotNull(evaluationRequests.injuryAnswer)))
    .orderBy(desc(evaluationRequests.confirmedAt)).limit(1);
  return needsCall(last?.injuryAnswer) ? last : undefined;
}

/** A member the coach has not seen may be the same athlete, for example from another invitation of this child. The lock: two accepted at once see each other. */
async function hasNewMatch(tx: Transaction, request: RequestRow): Promise<boolean> {
  await lockLimits(tx, request.organizationId);
  return (await matchesOf(tx, request)).some((m) => !request.knownMatches?.includes(m.athleteId));
}

/** The consent email, or the invitation to the account. False when it did not go out. Never throws: the change is saved. */
async function tellFamily(completed: Awaited<ReturnType<typeof complete>>, actorId: string, client: Client): Promise<boolean> {
  try {
    return (await tellNewAthlete(completed, actorId, client)).emailed === true;
  } catch (error) {
    console.error("Evaluation invitation: the family could not be told:", completed.request.id, error instanceof Error ? error.name : "unknown error");
    return false;
  }
}

/** After the commit. Never throws: the change is saved, and the coach sees it in the list. */
async function tellOthers(row: Invitation, { held, declined, completed }: {
  held: RequestRow & { holdUntil: Date }; declined: DeclinedRequests["declined"]; completed: object | null;
}, emailed: boolean | undefined): Promise<void> {
  if (!completed) await sendApprovedEmail(held, row.session);
  await sendDeclinedEmails([{ sessionId: row.session.id, declined }]);
  const { status, payment } = row.request;
  const next = status === "booked" ? `The evaluation is booked.${emailed ? "" : " The email to set up the account could not be sent, so contact the family. An organization admin can send it again on the organization page after 7 days."}`
    : status === "awaiting_consent" ? (emailed ? "Book the evaluation once the parent has given consent." : "The email that asks for parental consent could not be sent. Send it again from the request.")
    : payment === "waived" ? "It is not booked yet. Open the request to see what to do first, and book the evaluation."
    : "Mark the evaluation paid when you have the payment.";
  await tellCoaches(row, "Evaluation invitation accepted", `A family accepted your invitation. ${next}`);
}
