/**
 * Sprint Form Reviews (AM-FEAT-028)
 *
 * athleteFormReviews: one row per YouTube video per athlete, posted by a coach. Visible to the athlete and to
 * writers (coach / org_admin / site admin) of the row's organization. The SQL migrations (0189, 0193, 0194) must match this exactly.
 * CASCADE on athlete and organization: deleteAthlete, hardDeleteUser and deleteOrganization hard-delete those rows.
 */

import { sql } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, date, boolean, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { organizations, users } from "./core";
import { events } from "./events";
import { SPRINT_PHASES } from "../../athlete-form-reviews";

export const athleteFormReviews = pgTable("athlete_form_reviews", {
  id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
  athleteId: varchar("athlete_id", { length: 36 }).notNull().references(() => users.id, { onDelete: "cascade" }),
  organizationId: varchar("organization_id", { length: 36 }).notNull().references(() => organizations.id, { onDelete: "cascade" }),
  authorId: varchar("author_id", { length: 36 }).references(() => users.id, { onDelete: "set null" }),
  eventId: varchar("event_id", { length: 36 }).references(() => events.id, { onDelete: "set null" }),
  // Derived on the server from the submitted URL; videoUrl is rebuilt from it. Null on an image-only review (0194).
  videoId: text("video_id"),
  videoUrl: text("video_url"),
  source: text("source").default("manual").notNull(),
  title: text("title").notNull(),
  sprintPhase: text("sprint_phase", { enum: SPRINT_PHASES }),
  cue: text("cue"),
  drill: text("drill"),
  summary: text("summary"),
  mediaReleaseConfirmed: boolean("media_release_confirmed").notNull(),
  // No DB default: the client sends the coach's local date
  reviewedOn: date("reviewed_on").notNull(),
  // AM-FEAT-035: the training day the clip shows, the device run on that day (calculationMetadata.runId, verified on
  // write; no FK), and the coach's opt-in to show the item on the individual report. SQL: migration 0193.
  sessionDate: date("session_date"),
  runId: text("run_id"),
  includeOnReports: boolean("include_on_reports").default(false).notNull(),
  // AM-FEAT-035: a kinogram is stored at form-reviews/<organizationId>/<id>.jpg in the private bucket. SQL: migration 0194.
  hasImage: boolean("has_image").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  athleteOrgVideoUnique: uniqueIndex("athlete_form_reviews_org_athlete_video_uniq").on(table.organizationId, table.athleteId, table.videoId),
  athleteOrgReviewedIdx: index("athlete_form_reviews_athlete_org_reviewed_idx").on(table.athleteId, table.organizationId, table.reviewedOn),
  athleteOrgSessionIdx: index("athlete_form_reviews_athlete_org_session_idx").on(table.athleteId, table.organizationId, table.sessionDate),
  runNeedsSession: check("athlete_form_reviews_run_needs_session", sql`${table.runId} IS NULL OR ${table.sessionDate} IS NOT NULL`),
}));

export type AthleteFormReview = typeof athleteFormReviews.$inferSelect;
export type InsertAthleteFormReview = typeof athleteFormReviews.$inferInsert;
