/**
 * Evaluation requests of families without an account (AM-FEAT-038).
 *
 * SECURITY MODEL: no sign-in. A valid request always gets the same answer, so nobody learns whether an address is known.
 * The token of the confirm link is the permission for one request; it travels in the body, never in a path that is
 * logged, and opening the link changes nothing. No answer holds the athlete, the injury answer or the payment link.
 */

import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { evaluationRequestSchema } from "@shared/evaluation-requests";
import { acceptInvitation, lookUpInvitation } from "../services/evaluation-invitation-service";
import { confirmRequest, lookUpRequest, submitRequest } from "../services/evaluation-request-service";
import { notFound, SessionRuleError } from "../services/session-changes";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";

const limiter = (limit: number) => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, "auth"),
});

const tokenSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) });
const tokenOf = (body: unknown): string => {
  const input = tokenSchema.safeParse(body);
  if (!input.success) throw notFound();
  return input.data.token;
};

const handle = (handler: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  res.set("Cache-Control", "private, no-store");
  try {
    await handler(req, res);
  } catch (error) {
    if (error instanceof SessionRuleError) return res.status(error.status).json({ message: error.message, code: error.code });
    // The web form shows the problems itself. The issues can repeat what was typed.
    if (error instanceof z.ZodError) return res.status(400).json({ message: "Check the form and try again." });
    // Not the error itself: a database error holds the query parameters
    console.error("Evaluation request failed:", error instanceof Error ? error.name : "unknown error");
    res.status(500).json({ message: "An error occurred. Please try again." });
  }
};

export function registerEvaluationRequestRoutes(app: Express) {
  // Each one sends an email to an address nobody has proven yet
  app.post("/api/public/evaluation-requests", limiter(10), handle(async (req, res) => {
    await submitRequest(evaluationRequestSchema.parse({ injuryAnswer: null, ...req.body }));
    res.status(202).json({});
  }));

  const linkLimiter = limiter(30);
  app.post("/api/public/evaluation-requests/lookup", linkLimiter, handle(async (req, res) => {
    res.json(await lookUpRequest(tokenOf(req.body)));
  }));
  app.post("/api/public/evaluation-requests/confirm", linkLimiter, handle(async (req, res) => {
    res.json(await confirmRequest(tokenOf(req.body)));
  }));

  // The link of a coach's invitation
  app.post("/api/public/evaluation-invitations/lookup", linkLimiter, handle(async (req, res) => {
    res.json(await lookUpInvitation(tokenOf(req.body)));
  }));
  app.post("/api/public/evaluation-invitations/accept", linkLimiter, handle(async (req, res) => {
    res.json(await acceptInvitation(tokenOf(req.body), { ip: req.ip, userAgent: req.get("user-agent") }));
  }));
}
