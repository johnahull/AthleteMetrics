/**
 * The family's schedule, booking and My sessions (AM-FEAT-038)
 *
 * SECURITY MODEL: the caller acts for themself and for each child with an active parent link, with a verified email
 * (familyOf), whatever other role the account holds. Never session.user.role, and nothing for a coach, org admin or site
 * admin as such. Only organizations with Sessions on. Everything else, also a session the family may not know about,
 * gives the same 404. The answers never name another athlete or say how many are booked (V3).
 */

import type { Express, Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { db } from "../db";
import { replySchema } from "@shared/session-bookings";
import { requireAuth } from "../middleware";
import { requireSessionsEnabled } from "../middleware/require-sessions-enabled";
import { bookableOrganizationId, familyOf, findBooking, getFamilyBookings, getSchedule } from "../services/family-session-service";
import { listSessionMemberships } from "../services/session-athlete-service";
import { bookAthlete, endBooking, setReply } from "../services/session-booking-service";
import { notFound } from "../services/session-changes";
import { sessionOrganizationId } from "../services/training-session-service";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";
import { handle } from "./training-session-routes";

const uuid = z.string().uuid();
const bookSchema = z.object({ athleteId: z.string().uuid("Choose an athlete") }).strict();

// Every booking emails the family; a cancellation on the day emails every coach, so fewer of those
const writeLimiter = (limit: number) => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit,
  keyGenerator: (req) => req.session?.user?.id ?? ipKeyGenerator(req.ip ?? "unknown"),
  message: { message: "Too many requests, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, "general"),
});

/** Signed in, and the organization of the row in the URL has Sessions on */
const ofRow = (organizationOf: (id: string) => Promise<string | undefined>) => [
  requireAuth,
  requireSessionsEnabled(async (req: Request) => {
    const id = uuid.safeParse(req.params.id);
    return id.success ? organizationOf(id.data) : undefined;
  }),
];
const ofSession = ofRow(sessionOrganizationId);
const ofBooking = ofRow(async (id) => (await findBooking(id))?.organizationId);

export function registerFamilySessionRoutes(app: Express) {
  // For the menu
  app.get("/api/my/session-access", requireAuth, handle("checking access to sessions", async (req, res) => {
    res.json({ available: (await listSessionMemberships(await familyOf(req.session.user!))).length > 0 });
  }));

  app.get("/api/my/session-schedule", requireAuth, handle("loading the schedule", async (req, res) => {
    const viewer = req.session.user!;
    const schedule = await getSchedule(viewer.id, await familyOf(viewer));
    if (!schedule) throw notFound();
    res.set("Cache-Control", "private, no-store").json(schedule);
  }));

  app.get("/api/my/sessions/:id", ofSession, handle("loading the session", async (req, res) => {
    const viewer = req.session.user!;
    const schedule = await getSchedule(viewer.id, await familyOf(viewer), req.params.id);
    if (!schedule?.sessions.length) throw notFound();
    res.set("Cache-Control", "private, no-store").json(schedule);
  }));

  app.get("/api/my/session-bookings", requireAuth, handle("loading your sessions", async (req, res) => {
    const viewer = req.session.user!;
    const bookings = await getFamilyBookings(viewer.id, await familyOf(viewer));
    if (!bookings) throw notFound();
    res.set("Cache-Control", "private, no-store").json(bookings);
  }));

  app.post("/api/my/sessions/:id/bookings", ofSession, writeLimiter(60), handle("signing up for the session", async (req, res) => {
    const actorId = req.session.user!.id;
    const organizationId = await bookableOrganizationId(req.params.id);
    const family = (await listSessionMemberships(await familyOf({ id: actorId }))).filter((m) => m.organizationId === organizationId);
    if (family.length === 0) throw notFound(); // before the body is read: its errors would tell that the session exists
    const { athleteId } = bookSchema.parse(req.body);
    if (!family.some((m) => m.id === athleteId)) throw notFound();
    const booking = await db.transaction((tx) => bookAthlete(tx, { sessionId: req.params.id, athleteId, actor: { type: "family", id: actorId } }));
    res.status(201).json({ id: booking.id });
  }));

  app.post("/api/my/session-bookings/:id/cancel", ofBooking, writeLimiter(10), handle("cancelling the spot", async (req, res) => {
    const actorId = req.session.user!.id;
    const booking = await findBooking(req.params.id);
    if (!booking || !(await familyOf({ id: actorId })).includes(booking.athleteId)) throw notFound();
    await db.transaction((tx) => endBooking(tx, {
      sessionId: booking.sessionId, bookingId: req.params.id, reason: "cancelled_by_family", actor: { type: "family", id: actorId },
    }));
    res.json({ id: req.params.id });
  }));

  app.post("/api/my/session-bookings/:id/reply", ofBooking, writeLimiter(60), handle("saving the answer", async (req, res) => {
    const actorId = req.session.user!.id;
    const booking = await findBooking(req.params.id);
    const athleteIds = await familyOf({ id: actorId });
    if (!booking || !athleteIds.includes(booking.athleteId)) throw notFound();
    const input = replySchema.parse(req.body);
    await db.transaction((tx) => setReply(tx, { ...input, sessionId: booking.sessionId, bookingId: req.params.id, athleteIds, actor: { type: "family", id: actorId } }));
    res.json({ id: req.params.id, reply: input.reply });
  }));
}
