/**
 * Organization session settings (AM-FEAT-038)
 *
 * One row per organization, created on the first save; no row means the defaults (everything off).
 * CASCADE on organization delete. The SQL migrations (0198, 0204, 0207, 0210) must match this definition exactly.
 */

import { sql } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, date, boolean, integer, check } from "drizzle-orm/pg-core";
import { organizations } from "./core";
import { EVALUATION_HOLD_HOURS_DEFAULT, EVALUATION_HOLD_HOURS_MAX, EVALUATION_HOLD_HOURS_MIN, SESSION_MESSAGE_DEFAULTS } from "../../session-settings";

export const sessionSettings = pgTable("session_settings", {
  organizationId: varchar("organization_id", { length: 36 }).primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  sessionsEnabled: boolean("sessions_enabled").default(false).notNull(),
  publicPageEnabled: boolean("public_page_enabled").default(false).notNull(),
  // Always lowercase (the API lowercases it), so the unique constraint ignores case
  publicSlug: varchar("public_slug", { length: 60 }).unique(),
  // IANA name. No default: a guessed zone would shift every session time
  timeZone: varchar("time_zone", { length: 64 }),
  websiteUrl: text("website_url"),
  contactNumber: varchar("contact_number", { length: 30 }),
  introSentence: varchar("intro_sentence", { length: 200 }),
  messageNewVisitor: varchar("message_new_visitor", { length: 200 }).default(SESSION_MESSAGE_DEFAULTS.messageNewVisitor).notNull(),
  messageFull: varchar("message_full", { length: 200 }).default(SESSION_MESSAGE_DEFAULTS.messageFull).notNull(),
  messageEmpty: varchar("message_empty", { length: 200 }).default(SESSION_MESSAGE_DEFAULTS.messageEmpty).notNull(),
  evaluationUrl: text("evaluation_url"),
  // Shown and emailed after a family confirms an evaluation request, and after the coach approves it. The approval
  // message and the payment link must not reach the public page or anyone before the approval.
  messageAfterRequest: text("message_after_request"),
  afterRequestUrl: text("after_request_url"),
  messageAfterApproval: text("message_after_approval"),
  paymentUrl: text("payment_url"),
  // An approved evaluation request keeps its place this long while the family pays
  evaluationHoldHours: integer("evaluation_hold_hours").default(EVALUATION_HOLD_HOURS_DEFAULT).notNull(),
  // Off: the request form does not ask about injuries, and no answer is stored
  evaluationAsksInjury: boolean("evaluation_asks_injury").default(true).notNull(),
  waiverUrl: text("waiver_url"),
  waiverRequired: boolean("waiver_required").default(false).notNull(),
  waiverCurrentVersion: integer("waiver_current_version").default(1).notNull(),
  waiverOldestAcceptedVersion: integer("waiver_oldest_accepted_version").default(1).notNull(),
  // The agreement a payer accepts before Stripe (AM-FEAT-039), and the date of its text
  enrollmentAgreementUrl: text("enrollment_agreement_url"),
  enrollmentAgreementVersion: date("enrollment_agreement_version"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // Last save of the settings, used to refuse a stale save; publishing a waiver version leaves it alone
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  waiverVersionsValid: check("session_settings_waiver_versions_valid", sql`${table.waiverOldestAcceptedVersion} >= 1 AND ${table.waiverOldestAcceptedVersion} <= ${table.waiverCurrentVersion}`),
  enabledNeedsTimeZone: check("session_settings_enabled_needs_time_zone", sql`NOT ${table.sessionsEnabled} OR ${table.timeZone} IS NOT NULL`),
  evaluationHoldHoursValid: check("session_settings_evaluation_hold_hours_valid", sql`${table.evaluationHoldHours} BETWEEN ${sql.raw(`${EVALUATION_HOLD_HOURS_MIN} AND ${EVALUATION_HOLD_HOURS_MAX}`)}`),
  publicNeedsSlug: check("session_settings_public_needs_slug", sql`NOT ${table.publicPageEnabled} OR ${table.publicSlug} IS NOT NULL`),
}));

export type SessionSettings = typeof sessionSettings.$inferSelect;
export type InsertSessionSettings = typeof sessionSettings.$inferInsert;
