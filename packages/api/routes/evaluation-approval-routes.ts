/**
 * The coach answers evaluation requests (AM-FEAT-038)
 *
 * SECURITY MODEL: only a coach or org admin of the REQUEST's organization (hasOrgRole, never session.user.role) or a
 * site admin, and only while that organization has Sessions on. Everyone else gets the same 404 as for an unknown one.
 * The injury answer is for the coaches and admins of the organization, not for a site admin without a role there; never
 * send it anywhere else, or to AI or MCP.
 */

import type { Express, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { evaluationCompleteSchema, evaluationInvitationSchema, type CoachEvaluationRequests } from "@shared/evaluation-requests";
import { hasOrgRole } from "../permissions/measurement-helpers";
import {
  approveRequest, bookRequest, completeRequest, declineRequest, dismissRefundCheck, holdHours, listRefundChecks, listRequests, refundOrganizationId, requestOrganizationId, resendConsent,
} from "../services/evaluation-approval-service";
import { inviteFamily } from "../services/evaluation-invitation-service";
import type { AuthenticatedRequest } from "../middleware";
import { SessionRuleError } from "../services/session-changes";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";
import { consentMutateLimiter } from "./coppa-routes";
import { coachOf, handle, ofOrganization, ofSession } from "./training-session-routes";

const ofRequest = coachOf(requestOrganizationId);
const ofRefund = coachOf(refundOrganizationId);
// Each one sends an email to an address the coach typed
const inviteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: (req) => req.session?.user?.id ?? ipKeyGenerator(req.ip ?? "unknown"),
  message: { message: "Too many invitations, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, "general"),
});

const clientOf = (req: AuthenticatedRequest) => ({ ip: req.ip, userAgent: req.get("user-agent") });

/** Only the name of an unexpected error is logged: a database error holds the query parameters, here a child's name and birth date */
const guarded = (what: string, handler: (req: AuthenticatedRequest, res: Response) => Promise<unknown>) => handle(what, async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    if (error instanceof SessionRuleError || error instanceof z.ZodError) throw error;
    throw new Error(error instanceof Error ? error.name : "unknown error");
  }
});

export function registerEvaluationApprovalRoutes(app: Express) {
  app.get("/api/organizations/:id/evaluation-requests", ofOrganization, guarded("loading the requests", async (req, res) => {
    const staff = await hasOrgRole({ id: req.session.user!.id }, req.params.id, "coach");
    res.set("Cache-Control", "private, no-store");
    const [requests, refunds, hours] = await Promise.all([listRequests(req.params.id, staff), listRefundChecks(req.params.id), holdHours(req.params.id)]);
    res.json({ requests, refunds, holdHours: hours } satisfies CoachEvaluationRequests);
  }));
  app.delete("/api/evaluation-refunds/:id", ofRefund, guarded("dismissing the refund", async (req, res) => {
    await dismissRefundCheck(req.params.id);
    res.json({});
  }));
  app.post("/api/sessions/:id/evaluation-invitations", ofSession, inviteLimiter, guarded("sending the invitation", async (req, res) => {
    await inviteFamily(req.params.id, req.session.user!.id, evaluationInvitationSchema.parse(req.body));
    res.status(201).json({});
  }));
  app.post("/api/evaluation-requests/:id/approve", ofRequest, guarded("approving the request", async (req, res) => {
    await approveRequest(req.params.id, req.session.user!.id);
    res.json({});
  }));
  app.post("/api/evaluation-requests/:id/decline", ofRequest, guarded("declining the request", async (req, res) => {
    await declineRequest(req.params.id, req.session.user!.id);
    res.json({});
  }));
  app.post("/api/evaluation-requests/:id/complete", ofRequest, guarded("booking the evaluation", async (req, res) => {
    res.json(await completeRequest(req.params.id, req.session.user!.id, evaluationCompleteSchema.parse(req.body), clientOf(req)));
  }));
  app.post("/api/evaluation-requests/:id/send-consent", ofRequest, consentMutateLimiter, guarded("sending the consent email", async (req, res) => {
    res.json(await resendConsent(req.params.id, clientOf(req)));
  }));
  app.post("/api/evaluation-requests/:id/book", ofRequest, guarded("booking the evaluation", async (req, res) => {
    res.json(await bookRequest(req.params.id, req.session.user!.id));
  }));
}
