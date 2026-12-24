/**
 * A coach invites a family to an evaluation slot (AM-FEAT-038, Q10): invite, and the family accepts with the emailed link.
 *
 * An invitation is a row of evaluation_requests with status "invited" and no sport. It makes no account and holds no
 * place. Accepting it does what an approval does (evaluation-approval-service.ts), and with nothing to pay also what
 * "waived" does, recorded as the coach who invited. Nobody learns whether an address has an account.
 */

import crypto from "crypto";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import { evaluationRequests, organizations, sessionSettings, trainingSessions } from "@shared/schema";
import { EVALUATION_MAX_INVITED, EVALUATION_MAX_LIVE, type EvaluationInvitationInput, type EvaluationInvitationView } from "@shared/evaluation-requests";
import { hashToken } from "../lib/token-hash";
import { organizationsWithSessions } from "../middleware/require-sessions-enabled";
import { complete, findMatches, invitationEnds, recordAnswer, sendApprovedEmail, takePlace, tellNewAthlete, type Client, type RequestRow } from "./evaluation-approval-service";
import { footer, isAdult, lockLimits, mailbox, openInvitation, sameAthleteAndSession, send, sendDeclinedEmails, slotOf, tellCoaches, whenText } from "./evaluation-request-service";
import { isSessionFull, lockSession, notFound, SessionRuleError, type SessionRow, type Transaction } from "./session-changes";
import { appUrl, momentText } from "./session-email-service";

const isOpen = (session: SessionRow) => session.status === "published" && session.bookingMode === "request" && session.startsAt > new Date();
const unavailable = () => new SessionRuleError(409, "This time is no longer available. Contact the organization for another one.", "unavailable");

// Invite

export async function inviteFamily(sessionId: string, actorId: string, { relation, payment, newAthlete, ...family }: EvaluationInvitationInput): Promise<void> {
  const token = crypto.randomBytes(32).toString("hex");
  const { session, request } = await db.transaction(async (tx) => {
    const session = await lockSession(tx, sessionId);
    if (!isOpen(session)) throw new SessionRuleError(409, "This session does not take evaluation requests.", "unavailable");
    if (await isSessionFull(tx, sessionId)) throw new SessionRuleError(409, "This session is full.", "full");
    const adult = isAdult(family.birthDate, session);
    if (relation === "self" && !adult) throw new SessionRuleError(400, "The athlete is under 18 on that date, so invite a parent or guardian.", "needs_parent");
    if (relation === "parent" && adult) throw new SessionRuleError(400, "The athlete is 18 or over on that date, so invite the athlete.", "not_a_minor");
    if (adult !== (session.ageGroup === "adult")) throw new SessionRuleError(400, "This session is for a different age group.", "wrong_age_group");

    await lockLimits(tx, session.organizationId);
    const open = and(eq(evaluationRequests.organizationId, session.organizationId), openInvitation());
    const [{ all, ofMailbox }] = await tx.select({
      all: count(), ofMailbox: sql<number>`count(*) FILTER (WHERE ${mailbox(evaluationRequests.contactEmail)} = ${mailbox(family.contactEmail)})`.mapWith(Number),
    }).from(evaluationRequests).where(open);
    const values = { ...family, sessionId, organizationId: session.organizationId, status: "invited" as const, invitedBy: actorId, payment: payment === "waived" ? payment : null, confirmTokenHash: hashToken(token), createdAt: new Date() };
    if ((await tx.select({ id: evaluationRequests.id }).from(evaluationRequests).where(and(open, sameAthleteAndSession({ ...values, id: "" }))).limit(1)).length > 0) {
      throw new SessionRuleError(409, "This athlete is already invited to this session. Withdraw that invitation first to send a new one.", "already_invited");
    }
    if (ofMailbox >= EVALUATION_MAX_LIVE) throw new SessionRuleError(409, `This address has ${EVALUATION_MAX_LIVE} open invitations already.`, "too_many_invitations");
    if (all >= EVALUATION_MAX_INVITED) throw new SessionRuleError(409, "Too many invitations are open. Withdraw some, or wait until families answer.", "too_many_invitations");

    const [request] = await tx.insert(evaluationRequests).values(values).returning();
    // Accepting books at once, so the coach decides now. With a payment, the coach decides when it is marked paid.
    if (payment === "waived" && !newAthlete) {
      const matches = (await findMatches(session.organizationId, tx)).filter((m) => m.requestId === request.id).map((m) => m.name);
      if (matches.length > 0) throw new SessionRuleError(409, "A member may be the same athlete. Add a member to the session yourself.", "maybe_member", { matches });
    }
    await recordAnswer(tx, session, request.id, "evaluation_invited", actorId);
    return { session, request };
  });
  const { organization } = await slotOf(sessionId);
  const sent = await send(request.contactEmail!, {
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
    .where(and(eq(evaluationRequests.confirmTokenHash, hashToken(token)), isNull(evaluationRequests.sport), inArray(organizations.id, organizationsWithSessions())));
  if (!row) throw notFound();
  const { request, session } = row;
  const until = request.status === "invited" ? invitationEnds(request, session) : request.holdUntil;
  if (request.status === "declined" || request.status === "expired" || session.startsAt <= new Date() || (until && until <= new Date())) throw notFound();
  if (session.status === "cancelled") throw unavailable();
  return row;
}
type Invitation = Awaited<ReturnType<typeof invitationOf>>;

const requireFree = async (tx: Transaction | typeof db, session: SessionRow) => {
  if (!isOpen(session) || (await isSessionFull(tx, session.id))) throw unavailable();
};

const viewOf = ({ request, session, organization, message, url }: Invitation): EvaluationInvitationView => {
  const status = request.status as EvaluationInvitationView["status"];
  const until = status === "invited" ? invitationEnds(request, session) : request.holdUntil;
  return {
    status, payment: request.payment === "waived" ? "waived" : "link", organization, session: session.name, when: whenText(session),
    until: until && momentText(until, session.timeZone), next: status === "awaiting_payment" ? { message, url } : null,
  };
};

/** Changes nothing, so a mail scanner that opens the link accepts nothing */
export async function lookUpInvitation(token: string): Promise<EvaluationInvitationView> {
  const row = await invitationOf(db, token);
  if (row.request.status === "invited") await requireFree(db, row.session);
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
    const actorId = request.invitedBy;
    if (!actorId) throw notFound(); // the coach's account is gone, and the booking needs one
    await requireFree(tx, session);
    // The family's own request for the same athlete, so it is not declined by email
    await tx.delete(evaluationRequests).where(and(sameAthleteAndSession(request), inArray(evaluationRequests.status, ["unconfirmed", "requested"])));
    const { request: held, declined } = await takePlace(tx, session, request, actorId);
    const completed = request.payment === "waived" ? await complete(tx, session, held, actorId, { payment: "waived", athleteId: null }) : null;
    return { row: await invitationOf(tx, token), after: { actorId, held, declined, completed } };
  });
  if (after) void tell(row, after, client);
  return viewOf(row);
}

/** After the commit. Never throws: the change is saved, and the coach sees it in the list. */
async function tell(row: Invitation, { actorId, held, declined, completed }: {
  actorId: string; held: RequestRow & { holdUntil: Date }; declined: Parameters<typeof sendDeclinedEmails>[1]; completed: Awaited<ReturnType<typeof complete>> | null;
}, client: Client): Promise<void> {
  try {
    if (completed) await tellNewAthlete(completed, actorId, client);
    else await sendApprovedEmail(held, row.session);
  } catch (error) {
    console.error("Evaluation invitation: the family could not be told:", held.id, error instanceof Error ? error.name : "unknown error");
  }
  await sendDeclinedEmails(row.session.id, declined);
  await tellCoaches(row, "Evaluation invitation accepted", {
    booked: "A family accepted your invitation. The evaluation is booked.",
    awaiting_consent: "A family accepted your invitation. Book the evaluation once the parent has given consent.",
    awaiting_payment: "A family accepted your invitation. Mark the evaluation paid when you have the payment.",
  }[row.request.status as "booked" | "awaiting_consent" | "awaiting_payment"]);
}
