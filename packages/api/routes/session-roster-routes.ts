/**
 * Bookings by a coach, roster, check-in and attendance history (AM-FEAT-038)
 *
 * SECURITY MODEL: as in training-session-routes.ts: a coach or org admin of the ROW's organization or a site admin, with
 * Sessions on; everyone else gets 404. The answers name athletes: never reuse them for a family or the public page.
 * Date of birth and phones are not here: GET /api/athletes/:athleteId/session-info decides who sees them.
 */

import type { Express } from "express";
import { z } from "zod";
import { db } from "../db";
import { addBookingSchema, attendanceDoneSchema, checkInSchema } from "@shared/session-bookings";
import { bookAthlete, endBooking } from "../services/session-booking-service";
import { notFound } from "../services/session-changes";
import { getAttendance, getRoster, setAttendanceDone, setCheckIn } from "../services/session-roster-service";
import { handle, ofOrganization, ofSession } from "./training-session-routes";

function rowId(value: string): string {
  const id = z.string().uuid().safeParse(value);
  if (!id.success) throw notFound();
  return id.data;
}

export function registerSessionRosterRoutes(app: Express) {
  app.get("/api/sessions/:id/roster", ofSession, handle("loading the roster", async (req, res) => {
    res.set("Cache-Control", "private, no-store").json(await getRoster(req.params.id, req.session.user!.id));
  }));
  app.post("/api/sessions/:id/bookings", ofSession, handle("adding the athlete", async (req, res) => {
    const input = addBookingSchema.parse(req.body);
    const booking = await db.transaction((tx) => bookAthlete(tx, { sessionId: req.params.id, ...input, actor: { type: "coach", id: req.session.user!.id } }));
    res.status(201).json({ id: booking.id });
  }));
  app.post("/api/sessions/:id/bookings/:bookingId/remove", ofSession, handle("removing the athlete", async (req, res) => {
    const bookingId = rowId(req.params.bookingId);
    await db.transaction((tx) => endBooking(tx, { sessionId: req.params.id, bookingId, reason: "removed_by_coach", actor: { type: "coach", id: req.session.user!.id } }));
    res.json({ id: bookingId });
  }));
  app.put("/api/sessions/:id/bookings/:bookingId/check-in", ofSession, handle("saving the check-in", async (req, res) => {
    const { checkedIn } = checkInSchema.parse(req.body);
    await setCheckIn(req.params.id, rowId(req.params.bookingId), checkedIn, req.session.user!.id);
    res.json({ checkedIn });
  }));
  app.put("/api/sessions/:id/attendance-done", ofSession, handle("saving the attendance", async (req, res) => {
    const { done } = attendanceDoneSchema.parse(req.body);
    await setAttendanceDone(req.params.id, done, req.session.user!.id);
    res.json({ done });
  }));
  app.get("/api/organizations/:id/athletes/:athleteId/session-attendance", ofOrganization, handle("loading the attendance", async (req, res) => {
    res.set("Cache-Control", "private, no-store").json({ entries: await getAttendance(req.params.id, rowId(req.params.athleteId)) });
  }));
}
