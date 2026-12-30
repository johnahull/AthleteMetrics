/**
 * The answer and cancel links in a session email (AM-FEAT-038, requirement F3).
 *
 * SECURITY MODEL: no sign-in; the token is the permission, and only for its own booking, or for the dates that a weekly
 * email lists. The answer never holds an address. Looking it up changes nothing, so a mail scanner that opens the link
 * answers and cancels nothing. The token travels in the body, never in a path that is logged.
 * Every link that does not work, for whatever reason, gets the same 404.
 */

import type { Express, Request, Response } from "express";
import rateLimit, { ipKeyGenerator, type Options } from "express-rate-limit";
import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { sessionBookings, sessionCancelTokens, sessionEmailOutbox, sessionSettings, trainingSessions, users } from "@shared/schema";
import type { LinkedDates } from "@shared/family-sessions";
import { currentReply, replySchema } from "@shared/session-bookings";
import { hashToken } from "../lib/token-hash";
import { areSessionsEnabled } from "../middleware/require-sessions-enabled";
import { canReply, familyOutcome } from "../services/family-session-service";
import { endBooking, setReply } from "../services/session-booking-service";
import { notFound, SessionRuleError } from "../services/session-changes";
import { sessionTimeText, stillReaches } from "../services/session-email-service";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";

const limit = (options: Partial<Options>) => rateLimit({
  windowMs: 15 * 60 * 1000,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, "auth"),
  ...options,
});
/** Per link, so families on one network do not use up each other's requests; and a ceiling for the network */
const limiter = [
  limit({ limit: 300 }),
  limit({ limit: 30, keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? "unknown")}:${hashToken(String(req.body?.token))}` }),
];

const tokenSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) });
/** Without a booking: that of the link itself. A page that was open during the deploy of the weekly email does not send it. */
const cancelSchema = tokenSchema.extend({ bookingId: z.string().uuid().optional() });
const answerSchema = cancelSchema.extend({ bookingId: z.string().uuid() }).merge(replySchema);

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const input = schema.safeParse(body);
  if (!input.success) throw notFound();
  return input.data;
};

/** The dates behind a link: every date that the weekly email had, of any other email only the booking of the link. Not one the athlete was taken off: it may have changed since. */
async function datesOf(token: string) {
  const [link] = await db.select({ bookingId: sessionCancelTokens.bookingId, mail: sessionEmailOutbox, timeZone: sessionSettings.timeZone, athlete: users.firstName })
    .from(sessionCancelTokens)
    .innerJoin(sessionEmailOutbox, eq(sessionEmailOutbox.id, sessionCancelTokens.emailId))
    .innerJoin(sessionSettings, eq(sessionSettings.organizationId, sessionEmailOutbox.organizationId))
    .innerJoin(users, eq(users.id, sessionEmailOutbox.athleteId))
    .where(eq(sessionCancelTokens.tokenHash, hashToken(token)));
  if (!link?.timeZone || !(await areSessionsEnabled(link.mail.organizationId)) || !(await stillReaches(link.mail, link.timeZone))) throw notFound();
  const { mail, timeZone, athlete } = link;
  const isWeekly = mail.kind === "weekly";
  const dates = await db.select({ booking: sessionBookings, session: trainingSessions }).from(sessionBookings)
    .innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
    .where(and(
      inArray(sessionBookings.id, isWeekly ? (mail.payload as { sentBookingIds?: string[] }).sentBookingIds ?? [] : [link.bookingId]),
      eq(sessionBookings.athleteId, mail.athleteId), eq(sessionBookings.organizationId, mail.organizationId), ne(trainingSessions.status, "draft"),
      or(isNull(sessionBookings.endReason), inArray(sessionBookings.endReason, ["session_cancelled", "cancelled_by_family"])),
    ))
    .orderBy(asc(trainingSessions.startsAt), asc(trainingSessions.id));
  const now = new Date();
  if (!dates.some(({ booking, session }) => (isWeekly ? session.endsAt > now : canReply(session, booking)))) throw notFound();
  return { athlete, athleteId: mail.athleteId, timeZone, dates, ownBookingId: isWeekly ? undefined : link.bookingId };
}

/** The one date that is answered or cancelled */
async function dateOf(input: z.infer<typeof cancelSchema>) {
  const { athleteId, dates, ownBookingId } = await datesOf(input.token);
  const date = dates.find(({ booking, session }) => booking.id === (input.bookingId ?? ownBookingId) && canReply(session, booking));
  if (!date) throw notFound();
  return { athleteId, sessionId: date.session.id, bookingId: date.booking.id };
}

const handle = (handler: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  res.set("Cache-Control", "private, no-store");
  try {
    await handler(req, res);
  } catch (error) {
    if (error instanceof SessionRuleError && error.code === "time_changed") return res.status(409).json({ message: error.message, code: error.code });
    if (error instanceof SessionRuleError) return res.status(404).json({ message: "Not found" });
    // Not the error itself: a database error holds the query parameters
    console.error("Session cancel link failed:", error instanceof Error ? error.name : "unknown error");
    res.status(500).json({ message: "An error occurred. Please try again." });
  }
};

export function registerSessionCancelLinkRoutes(app: Express) {
  app.post("/api/public/session-cancel/lookup", limiter, handle(async (req, res) => {
    const { athlete, timeZone, dates } = await datesOf(parse(tokenSchema, req.body).token);
    res.json({
      athlete,
      dates: dates.map(({ booking, session }) => ({
        bookingId: booking.id, session: session.name, when: sessionTimeText(session.startsAt, session.endsAt, timeZone), startsAt: session.startsAt.toISOString(),
        programDate: !!session.programId, reply: booking.status === "active" ? currentReply(booking, session.startsAt) : null, canReply: canReply(session, booking),
        ended: booking.endReason && familyOutcome(booking.endReason),
      })),
    } satisfies LinkedDates);
  }));
  app.post("/api/public/session-cancel/reply", limiter, handle(async (req, res) => {
    const { reply, startsAt, ...link } = parse(answerSchema, req.body);
    const { athleteId, ...date } = await dateOf(link);
    await db.transaction((tx) => setReply(tx, { ...date, athleteIds: [athleteId], reply, startsAt, actor: { type: "email_link", id: null } }));
    res.json({ reply });
  }));
  app.post("/api/public/session-cancel", limiter, handle(async (req, res) => {
    const { sessionId, bookingId } = await dateOf(parse(cancelSchema, req.body));
    await db.transaction((tx) => endBooking(tx, { sessionId, bookingId, reason: "cancelled_by_family", actor: { type: "email_link", id: null } }));
    res.json({ cancelled: true });
  }));
}
