/**
 * The coach answers evaluation requests (AM-FEAT-038)
 *
 * SECURITY MODEL: only a coach or org admin of the REQUEST's organization (hasOrgRole, never session.user.role) or a
 * site admin, and only while that organization has Sessions on. Everyone else gets the same 404 as for an unknown one.
 * The injury answer is for the coaches and admins of the organization, not for a site admin without a role there; never
 * send it anywhere else, or to AI or MCP.
 */

import type { Express } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { evaluationBookSchema, evaluationCompleteSchema, evaluationInvitationSchema, type CoachEvaluationRequests } from "@shared/evaluation-requests";
import { hasOrgRole } from "../permissions/measurement-helpers";
import {
  approveRequest, bookRequest, completeRequest, declineRequest, dismissRefundCheck, holdHours, listRefundChecks, listRequests, refundOrganizationId, requestOrganizationId, resendConsent,
} from "../services/evaluation-approval-service";
import { inviteFamily } from "../services/evaluation-invitation-service";
import type { AuthenticatedRequest } from "../middleware";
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

export function registerEvaluationApprovalRoutes(app: Express) {
  app.get("/api/organizations/:id/evaluation-requests", ofOrganization, handle("loading the requests", async (req, res) => {
    const staff = await hasOrgRole({ id: req.session.user!.id }, req.params.id, "coach");
    res.set("Cache-Control", "private, no-store");
    const [requests, refunds, hours] = await Promise.all([listRequests(req.params.id, staff), listRefundChecks(req.params.id), holdHours(req.params.id)]);
    res.json({ requests, refunds, holdHours: hours } satisfies CoachEvaluationRequests);
  }));
  app.delete("/api/evaluation-refunds/:id", ofRefund, handle("dismissing the refund", async (req, res) => {
    await dismissRefundCheck(req.params.id);
    res.json({});
  }));
  app.post("/api/sessions/:id/evaluation-invitations", ofSession, inviteLimiter, handle("sending the invitation", async (req, res) => {
    await inviteFamily(req.params.id, req.session.user!.id, evaluationInvitationSchema.parse(req.body));
    res.status(201).json({});
  }));
  app.post("/api/evaluation-requests/:id/approve", ofRequest, handle("approving the request", async (req, res) => {
    await approveRequest(req.params.id, req.session.user!.id);
    res.json({});
  }));
  app.post("/api/evaluation-requests/:id/decline", ofRequest, handle("declining the request", async (req, res) => {
    await declineRequest(req.params.id, req.session.user!.id);
    res.json({});
  }));
  app.post("/api/evaluation-requests/:id/complete", ofRequest, handle("booking the evaluation", async (req, res) => {
    res.json(await completeRequest(req.params.id, req.session.user!.id, evaluationCompleteSchema.parse(req.body), clientOf(req)));
  }));
  app.post("/api/evaluation-requests/:id/send-consent", ofRequest, consentMutateLimiter, handle("sending the consent email", async (req, res) => {
    res.json(await resendConsent(req.params.id, clientOf(req)));
  }));
  app.post("/api/evaluation-requests/:id/book", ofRequest, handle("booking the evaluation", async (req, res) => {
    res.json(await bookRequest(req.params.id, req.session.user!.id, evaluationBookSchema.parse(req.body)));
  }));
}
