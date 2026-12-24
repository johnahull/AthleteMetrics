/**
 * The public schedule page (AM-FEAT-038, requirements P1-P6)
 *
 * SECURITY MODEL: no sign-in, so every column is named here and nothing is reused from the coach's or the family's
 * queries. Only published sessions ahead that are not hidden. An unknown link name, a page or Sessions that is off and a
 * deactivated organization all give the same 404.
 */

import type { Express } from "express";
import rateLimit from "express-rate-limit";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { organizations, sessionLocations, sessionSettings, trainingSessions } from "@shared/schema";
import type { PublicScheduleView } from "@shared/public-schedule";
import { sessionSettingsSchema } from "@shared/session-settings";
import { organizationsWithSessions } from "../middleware/require-sessions-enabled";
import { bookingAvailability } from "../services/family-session-service";
import { notFound } from "../services/session-changes";
import { hhmm } from "../services/training-session-service";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";
import { handle } from "./training-session-routes";

const NO_ROBOTS = ["X-Robots-Tag", "noindex, nofollow"] as const;

// Per address; families on one phone network or at one school can share it
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, "general"),
});

async function getPublicSchedule(slug: string): Promise<PublicScheduleView | undefined> {
  const name = sessionSettingsSchema.shape.publicSlug.safeParse(slug);
  if (!name.success || !name.data) return undefined;
  const [row] = await db.select({
    id: organizations.id,
    organization: {
      name: organizations.name, logoUrl: organizations.brandLogoUrl, introSentence: sessionSettings.introSentence, websiteUrl: sessionSettings.websiteUrl,
      contactNumber: sessionSettings.contactNumber, evaluationUrl: sessionSettings.evaluationUrl, messageNewVisitor: sessionSettings.messageNewVisitor,
      messageFull: sessionSettings.messageFull, messageEmpty: sessionSettings.messageEmpty,
    },
  })
    .from(sessionSettings).innerJoin(organizations, eq(organizations.id, sessionSettings.organizationId))
    .where(and(eq(sessionSettings.publicSlug, name.data), eq(sessionSettings.publicPageEnabled, true), inArray(organizations.id, organizationsWithSessions())));
  if (!row) return undefined;

  const sessions = await db.select({
    id: trainingSessions.id, name: trainingSessions.name, focus: trainingSessions.focus, sessionDate: trainingSessions.sessionDate,
    startTime: trainingSessions.startTime, endTime: trainingSessions.endTime, timeZone: trainingSessions.timeZone, area: sessionLocations.publicArea,
    bookingMode: trainingSessions.bookingMode,
    full: sql<boolean>`(SELECT count(*) FROM session_bookings b WHERE b.session_id = ${trainingSessions.id} AND b.status = 'active') >= ${trainingSessions.spots}`,
  })
    .from(trainingSessions).innerJoin(sessionLocations, eq(sessionLocations.id, trainingSessions.locationId))
    .where(and(
      eq(trainingSessions.organizationId, row.id), eq(trainingSessions.status, "published"), eq(trainingSessions.hidden, false), gt(trainingSessions.startsAt, new Date()),
    ))
    .orderBy(asc(trainingSessions.startsAt), asc(trainingSessions.name), asc(trainingSessions.id));

  return {
    organization: row.organization,
    sessions: sessions.map(({ bookingMode, full, startTime, endTime, ...s }) => ({
      ...s, startTime: hhmm(startTime), endTime: hhmm(endTime), availability: bookingAvailability(bookingMode, full),
    })),
  };
}

export function registerPublicScheduleRoutes(app: Express) {
  app.get("/api/public/schedules/:slug", limiter, handle("loading the schedule", async (req, res) => {
    res.set(...NO_ROBOTS).set("Cache-Control", "no-store");
    const schedule = await getPublicSchedule(req.params.slug);
    if (!schedule) throw notFound();
    res.json(schedule);
  }));

  // The pages themselves are the web app, served further on. Not robots.txt: a blocked page can still be listed by its address.
  app.get(["/schedule/:slug", "/schedule/:slug/request/:sessionId"], (_req, res, next) => {
    res.set(...NO_ROBOTS);
    next();
  });
}
