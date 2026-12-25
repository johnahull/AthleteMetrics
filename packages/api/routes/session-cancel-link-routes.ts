/**
 * The cancel link in a session email (AM-FEAT-038, requirement F3).
 *
 * SECURITY MODEL: no sign-in; the token is the permission, and only for its own booking. Looking it up changes nothing,
 * so a mail scanner that opens the link cancels nothing. The token travels in the body, never in a path that is logged.
 * Every link that does not work, for whatever reason, gets the same 404.
 */

import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { sessionBookings, sessionCancelTokens, sessionEmailOutbox, sessionSettings, trainingSessions, users } from "@shared/schema";
import { hashToken } from "../lib/token-hash";
import { areSessionsEnabled } from "../middleware/require-sessions-enabled";
import { endBooking } from "../services/session-booking-service";
import { notFound, SessionRuleError } from "../services/session-changes";
import { sessionTimeText } from "../services/session-email-service";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, "auth"),
});

const tokenSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) });

async function bookingOf(body: unknown) {
  const input = tokenSchema.safeParse(body);
  if (!input.success) throw notFound();
  const [row] = await db.select({
    bookingId: sessionBookings.id, organizationId: sessionBookings.organizationId, sessionId: trainingSessions.id, session: trainingSessions.name,
    startsAt: trainingSessions.startsAt, endsAt: trainingSessions.endsAt, timeZone: sessionSettings.timeZone, athlete: users.firstName,
    sentTo: sessionEmailOutbox.recipientEmail, emails: users.emails, parentEmail: users.parentEmail,
  })
    .from(sessionCancelTokens)
    .innerJoin(sessionBookings, eq(sessionBookings.id, sessionCancelTokens.bookingId))
    .innerJoin(sessionEmailOutbox, eq(sessionEmailOutbox.id, sessionCancelTokens.emailId))
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, sessionBookings.organizationId))
    .innerJoin(users, eq(users.id, sessionBookings.athleteId))
    .where(and(
      eq(sessionCancelTokens.tokenHash, hashToken(input.data.token)), eq(sessionBookings.status, "active"), isNull(sessionBookings.checkedInAt),
      eq(trainingSessions.status, "published"), gt(trainingSessions.startsAt, new Date()),
    ));
  const normal = (email: string | null) => email?.trim().toLowerCase();
  // A corrected address: whoever has the old mailbox must not keep the link
  if (row && ![...(row.emails ?? []), row.parentEmail].some((email) => normal(email) === normal(row.sentTo))) throw notFound();
  if (!row || !(await areSessionsEnabled(row.organizationId))) throw notFound();
  return row;
}

const handle = (handler: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  res.set("Cache-Control", "private, no-store");
  try {
    await handler(req, res);
  } catch (error) {
    if (error instanceof SessionRuleError) return res.status(404).json({ message: "Not found" });
    // Not the error itself: a database error holds the query parameters
    console.error("Session cancel link failed:", error instanceof Error ? error.name : "unknown error");
    res.status(500).json({ message: "An error occurred. Please try again." });
  }
};

export function registerSessionCancelLinkRoutes(app: Express) {
  app.post("/api/public/session-cancel/lookup", limiter, handle(async (req, res) => {
    const { athlete, session, startsAt, endsAt, timeZone } = await bookingOf(req.body);
    res.json({ athlete, session, when: sessionTimeText(startsAt, endsAt, timeZone!) });
  }));
  app.post("/api/public/session-cancel", limiter, handle(async (req, res) => {
    const { sessionId, bookingId } = await bookingOf(req.body);
    await db.transaction((tx) => endBooking(tx, { sessionId, bookingId, reason: "cancelled_by_family", actor: { type: "email_link", id: null } }));
    res.json({ cancelled: true });
  }));
}
