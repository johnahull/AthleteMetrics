/**
 * The coach answers evaluation requests (AM-FEAT-038)
 *
 * SECURITY MODEL: only a coach or org admin of the REQUEST's organization (hasOrgRole, never session.user.role) or a
 * site admin, and only while that organization has Sessions on. Everyone else gets the same 404 as for an unknown one.
 * The injury answer is for the coaches and admins of the organization, not for a site admin without a role there; never
 * send it anywhere else, or to AI or MCP.
 */

import type { Express, Response } from "express";
import { z } from "zod";
import { evaluationCompleteSchema } from "@shared/evaluation-requests";
import { hasOrgRole } from "../permissions/measurement-helpers";
import { approveRequest, bookRequest, completeRequest, declineRequest, listRequests, requestOrganizationId, resendConsent } from "../services/evaluation-approval-service";
import type { AuthenticatedRequest } from "../middleware";
import { SessionRuleError } from "../services/session-changes";
import { consentMutateLimiter } from "./coppa-routes";
import { coachOf, handle, ofOrganization } from "./training-session-routes";

const ofRequest = coachOf(requestOrganizationId);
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
    res.json({ requests: await listRequests(req.params.id, staff) });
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
