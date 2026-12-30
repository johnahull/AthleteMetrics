/**
 * Session schedule and programs (AM-FEAT-038)
 *
 * Tables only; the events tables are separate and unchanged. The SQL migrations (0199 and later) must match this file exactly.
 *
 * - Every table has organization_id ON DELETE CASCADE, so deleteOrganization removes everything in one statement.
 *   session_cancel_tokens has no organization or athlete of its own: it goes with its booking.
 * - Every table about an athlete has athlete_id ON DELETE CASCADE (deleteAthlete, hardDeleteUser). A COPPA deletion only
 *   soft-deletes the user, so services/athlete-session-data.ts deletes, exports and merges these tables. A new table
 *   with an athlete_id must be added there.
 * - Who did something is ON DELETE SET NULL: the record outlives the coach or parent.
 * - Other references have no delete action, so a session that was ever booked and a program that ever had an
 *   enrollment cannot be deleted (M6).
 * - References between these tables include organization_id, so a row cannot point into another organization. The one
 *   exception is session_history.session_id: it is ON DELETE SET NULL, which on a composite key would clear organization_id.
 */

import { sql, type AnyColumn } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, date, time, boolean, integer, jsonb, index, uniqueIndex, unique, check, foreignKey } from "drizzle-orm/pg-core";
import {
  bookingEndReasonEnum, bookingOverrideEnum, bookingReplyEnum, bookingStatusEnum, enrollmentEndReasonEnum, evaluationPaymentEnum, evaluationRequestStatusEnum, injuryAnswerEnum, sessionActorTypeEnum, sessionAgeGroupEnum,
  sessionBookingModeEnum, sessionHistoryEntityEnum, sessionLevelEnum, trainingProgramStatusEnum, trainingSessionStatusEnum,
} from "../enums";
import { organizations, users } from "./core";

const id = () => varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`);
const organizationId = () => varchar("organization_id", { length: 36 }).notNull().references(() => organizations.id, { onDelete: "cascade" });
const athleteId = () => varchar("athlete_id", { length: 36 }).notNull().references(() => users.id, { onDelete: "cascade" });
const actor = (name: string) => varchar(name, { length: 36 }).references(() => users.id, { onDelete: "set null" });
const instant = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => instant("created_at").defaultNow().notNull();
const updatedAt = () => instant("updated_at").defaultNow().notNull();

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const oneOf = (column: AnyColumn, values: readonly string[]) => sql`${column} IN (${list(values)})`;
const overridesValid = (column: AnyColumn) => sql`${column} <@ ARRAY[${list(bookingOverrideEnum)}]::text[]`;
const levelsValid = (column: AnyColumn) => sql`cardinality(${column}) > 0 AND ${column} <@ ARRAY[${list(sessionLevelEnum)}]::text[]`;

export const sessionLocations = pgTable("session_locations", {
  id: id(),
  organizationId: organizationId(),
  // Shown to everyone; no more exact than a city (P4)
  publicArea: text("public_area").notNull(),
  // Shown only after booking (B8), the map link too; a location has at least one of them
  address: text("address"),
  mapUrl: text("map_url"),
  retiredAt: instant("retired_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  idOrgUnique: unique("session_locations_id_org_unique").on(table.id, table.organizationId),
  orgIdx: index("session_locations_org_idx").on(table.organizationId),
  addressOrMap: check("session_locations_address_or_map", sql`${table.address} IS NOT NULL OR ${table.mapUrl} IS NOT NULL`),
}));

export const trainingPrograms = pgTable("training_programs", {
  id: id(),
  organizationId: organizationId(),
  name: text("name").notNull(),
  weeks: integer("weeks").notNull(),
  // It takes whoever fits one of them (fitsLevels in packages/shared/session-bookings.ts)
  levels: text("levels", { enum: sessionLevelEnum }).array().notNull(),
  shownPublicly: boolean("shown_publicly").default(false).notNull(),
  status: text("status", { enum: trainingProgramStatusEnum }).default("draft").notNull(),
  createdBy: actor("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  idOrgUnique: unique("training_programs_id_org_unique").on(table.id, table.organizationId),
  orgIdx: index("training_programs_org_idx").on(table.organizationId),
  weeksPositive: check("training_programs_weeks_positive", sql`${table.weeks} > 0`),
  levelsValid: check("training_programs_levels_valid", levelsValid(table.levels)),
  statusValid: check("training_programs_status_valid", oneOf(table.status, trainingProgramStatusEnum)),
}));

/**
 * One athlete in one program. end_date is exclusive (start + N weeks); only a profile merge that joins two overlapping
 * enrollments changes the dates. ended_on is the first day the athlete no longer attends when it stops early. Enrollments of one athlete in one program cannot overlap (G13):
 * the exclusion constraint program_enrollments_no_overlap, which Drizzle cannot declare, is in migration 0199 and in
 * scripts/apply-cascade-triggers.sh (CI).
 */
export const programEnrollments = pgTable("program_enrollments", {
  id: id(),
  organizationId: organizationId(),
  programId: varchar("program_id", { length: 36 }).notNull(),
  athleteId: athleteId(),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  endedOn: date("ended_on"),
  endReason: text("end_reason", { enum: enrollmentEndReasonEnum }),
  overrides: text("overrides", { enum: bookingOverrideEnum }).array().default(sql`'{}'::text[]`).notNull(),
  enrolledBy: actor("enrolled_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  idOrgUnique: unique("program_enrollments_id_org_unique").on(table.id, table.organizationId),
  programOrgFk: foreignKey({ name: "program_enrollments_program_org_fk", columns: [table.programId, table.organizationId], foreignColumns: [trainingPrograms.id, trainingPrograms.organizationId] }),
  programIdx: index("program_enrollments_program_idx").on(table.programId),
  athleteIdx: index("program_enrollments_athlete_idx").on(table.athleteId),
  dateOrder: check("program_enrollments_date_order", sql`${table.endDate} > ${table.startDate}`),
  endedInRange: check("program_enrollments_ended_in_range", sql`${table.endedOn} >= ${table.startDate} AND ${table.endedOn} <= ${table.endDate}`),
  endedComplete: check("program_enrollments_ended_complete", sql`(${table.endedOn} IS NULL) = (${table.endReason} IS NULL)`),
  endReasonValid: check("program_enrollments_end_reason_valid", oneOf(table.endReason, enrollmentEndReasonEnum)),
  overridesValid: check("program_enrollments_overrides_valid", overridesValid(table.overrides)),
}));

/**
 * One weekly time of a program (local time in the organization's zone). It runs from starts_on (NULL = from the start of
 * the program) up to, not including, ends_on (NULL = open). A change from a chosen week (G14) sets ends_on on this row and adds
 * one with that starts_on and replaces_series_id, so a removed or cancelled week can be followed to the new time.
 */
export const sessionSeries = pgTable("session_series", {
  id: id(),
  organizationId: organizationId(),
  programId: varchar("program_id", { length: 36 }).notNull(),
  // 0 = Sunday, as JavaScript getDay() and Postgres EXTRACT(DOW)
  dayOfWeek: integer("day_of_week").notNull(),
  startTime: time("start_time").notNull(),
  endTime: time("end_time").notNull(),
  locationId: varchar("location_id", { length: 36 }).notNull(),
  spots: integer("spots").notNull(),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  replacesSeriesId: varchar("replaces_series_id", { length: 36 }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  idOrgUnique: unique("session_series_id_org_unique").on(table.id, table.organizationId),
  programOrgFk: foreignKey({ name: "session_series_program_org_fk", columns: [table.programId, table.organizationId], foreignColumns: [trainingPrograms.id, trainingPrograms.organizationId] }).onDelete("cascade"),
  locationOrgFk: foreignKey({ name: "session_series_location_org_fk", columns: [table.locationId, table.organizationId], foreignColumns: [sessionLocations.id, sessionLocations.organizationId] }),
  replacesOrgFk: foreignKey({ name: "session_series_replaces_org_fk", columns: [table.replacesSeriesId, table.organizationId], foreignColumns: [table.id, table.organizationId] }),
  programIdx: index("session_series_program_idx").on(table.programId),
  dayValid: check("session_series_day_valid", sql`${table.dayOfWeek} BETWEEN 0 AND 6`),
  timeOrder: check("session_series_time_order", sql`${table.endTime} > ${table.startTime}`),
  spotsPositive: check("session_series_spots_positive", sql`${table.spots} > 0`),
  dateOrder: check("session_series_date_order", sql`${table.endsOn} >= ${table.startsOn}`),
  replacementHasStart: check("session_series_replacement_has_start", sql`${table.replacesSeriesId} IS NULL OR ${table.startsOn} IS NOT NULL`),
}));

/**
 * An enrolled athlete's place in a weekly time. to_date is exclusive; NULL means until the enrollment ends. A renewal
 * first sets to_date on the earlier spot, so at most one spot per athlete and weekly time is open.
 */
export const sessionStandingSpots = pgTable("session_standing_spots", {
  id: id(),
  organizationId: organizationId(),
  enrollmentId: varchar("enrollment_id", { length: 36 }).notNull(),
  seriesId: varchar("series_id", { length: 36 }).notNull(),
  athleteId: athleteId(),
  fromDate: date("from_date").notNull(),
  toDate: date("to_date"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  enrollmentOrgFk: foreignKey({ name: "session_standing_spots_enrollment_org_fk", columns: [table.enrollmentId, table.organizationId], foreignColumns: [programEnrollments.id, programEnrollments.organizationId] }).onDelete("cascade"),
  seriesOrgFk: foreignKey({ name: "session_standing_spots_series_org_fk", columns: [table.seriesId, table.organizationId], foreignColumns: [sessionSeries.id, sessionSeries.organizationId] }),
  oneOpen: uniqueIndex("session_standing_spots_one_open_uniq").on(table.athleteId, table.seriesId).where(sql`${table.toDate} IS NULL`),
  enrollmentIdx: index("session_standing_spots_enrollment_idx").on(table.enrollmentId),
  seriesIdx: index("session_standing_spots_series_idx").on(table.seriesId),
  dateOrder: check("session_standing_spots_date_order", sql`${table.toDate} >= ${table.fromDate}`),
}));

/** One dated session: an open session, one date of a program weekly time, or a program make-up date. */
export const trainingSessions = pgTable("training_sessions", {
  id: id(),
  organizationId: organizationId(),
  name: text("name").notNull(),
  focus: text("focus"),
  // It takes whoever fits one of them (fitsLevels in packages/shared/session-bookings.ts)
  levels: text("levels", { enum: sessionLevelEnum }).array().notNull(),
  locationId: varchar("location_id", { length: 36 }).notNull(),
  // Local date and times; Postgres derives the instants. The zone is copied from session_settings when the session is
  // created or its date or time is edited, so past sessions keep the zone they ran in.
  sessionDate: date("session_date").notNull(),
  startTime: time("start_time").notNull(),
  endTime: time("end_time").notNull(),
  timeZone: varchar("time_zone", { length: 64 }).notNull(),
  startsAt: instant("starts_at").generatedAlwaysAs(sql`((session_date + start_time) AT TIME ZONE time_zone)`).notNull(),
  endsAt: instant("ends_at").generatedAlwaysAs(sql`((session_date + end_time) AT TIME ZONE time_zone)`).notNull(),
  spots: integer("spots").notNull(),
  bookingMode: text("booking_mode", { enum: sessionBookingModeEnum }).notNull(),
  hidden: boolean("hidden").default(false).notNull(),
  status: text("status", { enum: trainingSessionStatusEnum }).default("draft").notNull(),
  cancelledAt: instant("cancelled_at"),
  cancelledBy: actor("cancelled_by"),
  programId: varchar("program_id", { length: 36 }),
  // A program date is keyed by weekly time and week (the Monday), so a moved or cancelled date is never created again
  seriesId: varchar("series_id", { length: 36 }),
  seriesWeek: date("series_week"),
  makeupForSessionId: varchar("makeup_for_session_id", { length: 36 }),
  // Outside programs: the dates of one repeat have the same id, and slot tells which of its weekly times a date is, also
  // after it moved. No parent row and no foreign key: every query on it must filter organization_id too.
  repeatId: varchar("repeat_id", { length: 36 }),
  repeatSlot: integer("repeat_slot"),
  // Set when the coach marks attendance done; nobody checked in and NULL here = "attendance not taken" (A5)
  attendanceDoneAt: instant("attendance_done_at"),
  attendanceDoneBy: actor("attendance_done_by"),
  createdBy: actor("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  idOrgUnique: unique("training_sessions_id_org_unique").on(table.id, table.organizationId),
  locationOrgFk: foreignKey({ name: "training_sessions_location_org_fk", columns: [table.locationId, table.organizationId], foreignColumns: [sessionLocations.id, sessionLocations.organizationId] }),
  programOrgFk: foreignKey({ name: "training_sessions_program_org_fk", columns: [table.programId, table.organizationId], foreignColumns: [trainingPrograms.id, trainingPrograms.organizationId] }),
  seriesOrgFk: foreignKey({ name: "training_sessions_series_org_fk", columns: [table.seriesId, table.organizationId], foreignColumns: [sessionSeries.id, sessionSeries.organizationId] }),
  makeupOrgFk: foreignKey({ name: "training_sessions_makeup_org_fk", columns: [table.makeupForSessionId, table.organizationId], foreignColumns: [table.id, table.organizationId] }),
  orgStartsIdx: index("training_sessions_org_starts_idx").on(table.organizationId, table.startsAt),
  // The coach week and month views filter on the local date (AM-FEAT-038)
  orgDateIdx: index("training_sessions_org_date_idx").on(table.organizationId, table.sessionDate),
  programIdx: index("training_sessions_program_idx").on(table.programId),
  seriesWeekUnique: uniqueIndex("training_sessions_series_week_uniq").on(table.seriesId, table.seriesWeek),
  repeatIdx: index("training_sessions_repeat_idx").on(table.repeatId),
  // One make-up per cancelled date (G9)
  makeupUnique: uniqueIndex("training_sessions_makeup_uniq").on(table.makeupForSessionId),
  timeOrder: check("training_sessions_time_order", sql`${table.endTime} > ${table.startTime}`),
  spotsPositive: check("training_sessions_spots_positive", sql`${table.spots} > 0`),
  levelsValid: check("training_sessions_levels_valid", levelsValid(table.levels)),
  bookingModeValid: check("training_sessions_booking_mode_valid", oneOf(table.bookingMode, sessionBookingModeEnum)),
  statusValid: check("training_sessions_status_valid", oneOf(table.status, trainingSessionStatusEnum)),
  cancelledAtSet: check("training_sessions_cancelled_at", sql`(${table.status} = 'cancelled') = (${table.cancelledAt} IS NOT NULL)`),
  hiddenIsAssigned: check("training_sessions_hidden_is_assigned", sql`NOT ${table.hidden} OR ${table.bookingMode} = 'coach_assigned'`),
  programIsAssigned: check("training_sessions_program_is_assigned", sql`${table.programId} IS NULL OR ${table.bookingMode} = 'coach_assigned'`),
  seriesWeekPair: check("training_sessions_series_week_pair", sql`(${table.seriesId} IS NULL) = (${table.seriesWeek} IS NULL)`),
  seriesWeekMonday: check("training_sessions_series_week_monday", sql`EXTRACT(ISODOW FROM ${table.seriesWeek}) = 1`),
  repeatPair: check("training_sessions_repeat_pair", sql`(${table.repeatId} IS NULL) = (${table.repeatSlot} IS NULL)`),
  repeatSlotValid: check("training_sessions_repeat_slot_valid", sql`${table.repeatSlot} BETWEEN 0 AND 13`),
  repeatNoProgram: check("training_sessions_repeat_no_program", sql`${table.repeatId} IS NULL OR ${table.programId} IS NULL`),
  programOnly: check("training_sessions_series_needs_program", sql`${table.programId} IS NOT NULL OR (${table.seriesId} IS NULL AND ${table.makeupForSessionId} IS NULL)`),
}));

/** One athlete on one session. An ended booking keeps its row; booking again adds a new one. */
export const sessionBookings = pgTable("session_bookings", {
  id: id(),
  organizationId: organizationId(),
  sessionId: varchar("session_id", { length: 36 }).notNull(),
  athleteId: athleteId(),
  // Set when the place comes from a program, make-up dates included
  enrollmentId: varchar("enrollment_id", { length: 36 }),
  status: text("status", { enum: bookingStatusEnum }).default("active").notNull(),
  bookedBy: actor("booked_by"),
  bookedAt: instant("booked_at").defaultNow().notNull(),
  // What the coach was warned about and accepted (B13)
  overrides: text("overrides", { enum: bookingOverrideEnum }).array().default(sql`'{}'::text[]`).notNull(),
  endedAt: instant("ended_at"),
  endedBy: actor("ended_by"),
  endReason: text("end_reason", { enum: bookingEndReasonEnum }),
  checkedInAt: instant("checked_in_at"),
  checkedInBy: actor("checked_in_by"),
  // Is the athlete coming? The answer counts only while reply_starts_at is the start of the session (currentReply), so a
  // moved session has no answer again.
  reply: text("reply", { enum: bookingReplyEnum }),
  replyStartsAt: instant("reply_starts_at"),
  repliedAt: instant("replied_at"),
  updatedAt: updatedAt(),
}, (table) => ({
  sessionOrgFk: foreignKey({ name: "session_bookings_session_org_fk", columns: [table.sessionId, table.organizationId], foreignColumns: [trainingSessions.id, trainingSessions.organizationId] }),
  // No SET NULL: it would clear organization_id too. An enrollment is ended, never deleted, except with its athlete.
  enrollmentOrgFk: foreignKey({ name: "session_bookings_enrollment_org_fk", columns: [table.enrollmentId, table.organizationId], foreignColumns: [programEnrollments.id, programEnrollments.organizationId] }),
  oneActive: uniqueIndex("session_bookings_one_active_uniq").on(table.sessionId, table.athleteId).where(sql`${table.status} = 'active'`),
  sessionIdx: index("session_bookings_session_idx").on(table.sessionId),
  athleteIdx: index("session_bookings_athlete_idx").on(table.athleteId),
  enrollmentIdx: index("session_bookings_enrollment_idx").on(table.enrollmentId),
  statusValid: check("session_bookings_status_valid", oneOf(table.status, bookingStatusEnum)),
  endedComplete: check("session_bookings_ended_complete", sql`(${table.status} = 'ended') = (${table.endedAt} IS NOT NULL) AND (${table.status} = 'ended') = (${table.endReason} IS NOT NULL)`),
  endReasonValid: check("session_bookings_end_reason_valid", oneOf(table.endReason, bookingEndReasonEnum)),
  overridesValid: check("session_bookings_overrides_valid", overridesValid(table.overrides)),
  replyValid: check("session_bookings_reply_valid", oneOf(table.reply, bookingReplyEnum)),
  replyComplete: check("session_bookings_reply_complete", sql`num_nonnulls(${table.reply}, ${table.replyStartsAt}, ${table.repliedAt}) IN (0, 3)`),
}));

/**
 * A family asks for an evaluation on a session with booking mode "request", without an account. It takes a place only
 * once the coach approved it, until hold_until (services/session-changes.ts, isFull). The job in
 * services/evaluation-request-service.ts deletes unconfirmed requests after 48 hours, and declined and expired ones 30
 * days after closed_at; 30 days after the session it clears the contact fields and the injury answer of a booked one.
 * injury_answer is for coaches and admins of the organization only: never in a public response, an email, AI features or
 * the MCP server.
 */
export const evaluationRequests = pgTable("evaluation_requests", {
  id: id(),
  organizationId: organizationId(),
  sessionId: varchar("session_id", { length: 36 }).notNull(),
  // NULL until the request is linked to an account
  athleteId: varchar("athlete_id", { length: 36 }).references(() => users.id, { onDelete: "cascade" }),
  status: text("status", { enum: evaluationRequestStatusEnum }).default("unconfirmed").notNull(),
  // NULL: the athlete is an adult who asked for themself, or the contact fields were cleared
  parentFirstName: text("parent_first_name"),
  parentLastName: text("parent_last_name"),
  // Always lowercase. NULL, like the parent name, phone and injury answer, after the cleanup of a booked request.
  contactEmail: text("contact_email"),
  contactPhone: varchar("contact_phone", { length: 30 }),
  athleteFirstName: text("athlete_first_name").notNull(),
  athleteLastName: text("athlete_last_name").notNull(),
  birthDate: date("birth_date").notNull(),
  // NULL: a coach invited the family (Q10), who had not sent a request of their own. Like the phone and the injury answer.
  sport: text("sport"),
  // Also NULL when the organization did not ask (session_settings.evaluation_asks_injury)
  injuryAnswer: text("injury_answer", { enum: injuryAnswerEnum }),
  // The coach who invited the family; what the acceptance books is recorded as theirs
  invitedBy: actor("invited_by"),
  // It started as a coach's invitation, so its link works on the page for invitations
  invitation: boolean("invitation").default(false).notNull(),
  // The members the coach saw as maybe the same athlete, and still invited a new one with nothing to pay
  knownMatches: varchar("known_matches", { length: 36 }).array(),
  // SHA-256 of the token in the confirm link
  confirmTokenHash: varchar("confirm_token_hash", { length: 64 }).notNull(),
  confirmedAt: instant("confirmed_at"),
  // The approved request keeps its place until then: the hours in session_settings (72 for consent), and never past the start of the session
  holdUntil: instant("hold_until"),
  payment: text("payment", { enum: evaluationPaymentEnum }),
  closedAt: instant("closed_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  sessionOrgFk: foreignKey({ name: "evaluation_requests_session_org_fk", columns: [table.sessionId, table.organizationId], foreignColumns: [trainingSessions.id, trainingSessions.organizationId] }).onDelete("cascade"),
  tokenUnique: unique("evaluation_requests_confirm_token_hash_unique").on(table.confirmTokenHash),
  sessionIdx: index("evaluation_requests_session_idx").on(table.sessionId),
  athleteIdx: index("evaluation_requests_athlete_idx").on(table.athleteId),
  orgEmailIdx: index("evaluation_requests_org_email_idx").on(table.organizationId, table.contactEmail),
  statusValid: check("evaluation_requests_status_valid", oneOf(table.status, evaluationRequestStatusEnum)),
  injuryValid: check("evaluation_requests_injury_valid", oneOf(table.injuryAnswer, injuryAnswerEnum)),
  paymentValid: check("evaluation_requests_payment_valid", oneOf(table.payment, evaluationPaymentEnum)),
  parentName: check("evaluation_requests_parent_name", sql`(${table.parentFirstName} IS NULL) = (${table.parentLastName} IS NULL)`),
  confirmedAtSet: check("evaluation_requests_confirmed_at", sql`(${table.status} IN ('unconfirmed', 'invited')) = (${table.confirmedAt} IS NULL) OR (${table.status} = 'declined' AND ${table.invitation})`),
  holdUntilSet: check("evaluation_requests_hold_until", sql`(${table.status} IN ('awaiting_payment', 'awaiting_consent')) = (${table.holdUntil} IS NOT NULL)`),
  contactKept: check("evaluation_requests_contact_kept", sql`${table.status} = 'booked' OR (${table.contactEmail} IS NOT NULL AND (num_nonnulls(${table.contactPhone}, ${table.sport}) = 2 OR num_nonnulls(${table.contactPhone}, ${table.sport}, ${table.injuryAnswer}) = 0))`),
  closedAtSet: check("evaluation_requests_closed_at", sql`(${table.status} IN ('declined', 'expired')) = (${table.closedAt} IS NOT NULL)`),
}));

/**
 * A payment the coach had marked for a child under 13 whose account and request were deleted without parental consent, so
 * the organization can refund it. Until a coach dismisses it, or EVALUATION_REFUND_DAYS. Nothing about the child: no name, birth date or athlete_id.
 */
export const evaluationRefundChecks = pgTable("evaluation_refund_checks", {
  id: id(),
  organizationId: organizationId(),
  // Always lowercase
  contactEmail: text("contact_email").notNull(),
  payment: text("payment", { enum: evaluationPaymentEnum }).notNull(),
  markedAt: instant("marked_at").notNull(),
}, (table) => ({
  orgIdx: index("evaluation_refund_checks_org_idx").on(table.organizationId),
  paymentValid: check("evaluation_refund_checks_payment_valid", oneOf(table.payment, evaluationPaymentEnum)),
}));

/** The cancel links in emails (F3): only the hash of each token. Every email has its own link, so a booking can have several. A link works only while the address of its email is on file. */
export const sessionCancelTokens = pgTable("session_cancel_tokens", {
  tokenHash: varchar("token_hash", { length: 64 }).primaryKey(),
  bookingId: varchar("booking_id", { length: 36 }).notNull().references(() => sessionBookings.id, { onDelete: "cascade" }),
  emailId: varchar("email_id", { length: 36 }).notNull().references(() => sessionEmailOutbox.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
}, (table) => ({
  bookingIdx: index("session_cancel_tokens_booking_idx").on(table.bookingId),
  emailIdx: index("session_cancel_tokens_email_idx").on(table.emailId),
}));

/**
 * Who changed what and when, with the earlier values (A7, A8). Append only: the application never updates a row, except
 * that a profile merge moves athlete_id. Never put an athlete's name in a row without athlete_id, and never put an
 * emergency contact in any row.
 */
export const sessionHistory = pgTable("session_history", {
  id: id(),
  organizationId: organizationId(),
  entityType: text("entity_type", { enum: sessionHistoryEntityEnum }).notNull(),
  // No foreign key: the row outlives a deleted draft session
  entityId: varchar("entity_id", { length: 36 }).notNull(),
  athleteId: varchar("athlete_id", { length: 36 }).references(() => users.id, { onDelete: "cascade" }),
  sessionId: varchar("session_id", { length: 36 }).references(() => trainingSessions.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  earlierValues: jsonb("earlier_values"),
  newValues: jsonb("new_values"),
  // actor_id is NULL for the email cancel link, for the system, and after the actor's account is deleted
  actorType: text("actor_type", { enum: sessionActorTypeEnum }).notNull(),
  actorId: actor("actor_id"),
  createdAt: createdAt(),
}, (table) => ({
  entityIdx: index("session_history_entity_idx").on(table.entityId),
  athleteIdx: index("session_history_athlete_idx").on(table.athleteId),
  sessionIdx: index("session_history_session_idx").on(table.sessionId),
  entityTypeValid: check("session_history_entity_type_valid", oneOf(table.entityType, sessionHistoryEntityEnum)),
  actorTypeValid: check("session_history_actor_type_valid", oneOf(table.actorType, sessionActorTypeEnum)),
  // Deletion and export find history by athlete_id
  athleteNamed: check("session_history_athlete_named", sql`${table.entityType} IN ('location', 'program', 'weekly_time', 'session') OR ${table.athleteId} IS NOT NULL`),
}));

export const sessionAthleteSettings = pgTable("session_athlete_settings", {
  id: id(),
  organizationId: organizationId(),
  athleteId: athleteId(),
  pausedAt: instant("paused_at"),
  pausedBy: actor("paused_by"),
  // Used only while the athlete has no date of birth (B10)
  coachSetGroup: text("coach_set_group", { enum: sessionAgeGroupEnum }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  orgAthleteUnique: uniqueIndex("session_athlete_settings_org_athlete_uniq").on(table.organizationId, table.athleteId),
  athleteIdx: index("session_athlete_settings_athlete_idx").on(table.athleteId),
  groupValid: check("session_athlete_settings_group_valid", oneOf(table.coachSetGroup, sessionAgeGroupEnum)),
}));

/** Coaches and admins of this organization only (R3). An emergency contact never goes into emails, AI features or exports to AI (R8). */
export const athleteSafetyInfo = pgTable("athlete_safety_info", {
  id: id(),
  organizationId: organizationId(),
  athleteId: athleteId(),
  emergencyContactName: text("emergency_contact_name"),
  emergencyContactPhone: varchar("emergency_contact_phone", { length: 30 }),
  updatedBy: actor("updated_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  orgAthleteUnique: uniqueIndex("athlete_safety_info_org_athlete_uniq").on(table.organizationId, table.athleteId),
  athleteIdx: index("athlete_safety_info_athlete_idx").on(table.athleteId),
}));

/**
 * A waiver the coach marked as on file by hand (A3). Separate from waiver_submissions, the Jotform intake. A record is
 * never edited: a mistake is voided and marked again (A8). A voided record does not count as on file. Since the yes/no
 * tick, signer_name and copy_location are empty and signed_on is the day of the tick, not the day it was signed.
 */
export const waiverRecords = pgTable("waiver_records", {
  id: id(),
  organizationId: organizationId(),
  athleteId: athleteId(),
  signerName: text("signer_name").notNull(),
  signedOn: date("signed_on").notNull(),
  waiverVersion: integer("waiver_version").notNull(),
  copyLocation: text("copy_location").notNull(),
  // A parent or guardian signed (a tick: the athlete was not known to be an adult that day). False: the athlete did, which counts only if they were an adult on signed_on
  signedByGuardian: boolean("signed_by_guardian").default(false).notNull(),
  markedBy: actor("marked_by"),
  createdAt: createdAt(),
  voidedAt: instant("voided_at"),
  voidedBy: actor("voided_by"),
}, (table) => ({
  athleteOrgIdx: index("waiver_records_athlete_org_idx").on(table.athleteId, table.organizationId),
  versionPositive: check("waiver_records_version_positive", sql`${table.waiverVersion} >= 1`),
}));

/** Queued emails, written in the transaction of the change they report and sent by a job at send_at (services/session-email-service.ts). Every email is about one athlete. gave_up_at stops the retries, and is also set while the email is being sent. */
export const sessionEmailOutbox = pgTable("session_email_outbox", {
  id: id(),
  organizationId: organizationId(),
  athleteId: athleteId(),
  sessionId: varchar("session_id", { length: 36 }),
  recipientEmail: text("recipient_email").notNull(),
  kind: text("kind").notNull(),
  payload: jsonb("payload"),
  sendAt: instant("send_at").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  lastError: text("last_error"),
  sentAt: instant("sent_at"),
  gaveUpAt: instant("gave_up_at"),
  dedupeKey: text("dedupe_key").notNull(),
  createdAt: createdAt(),
}, (table) => ({
  dedupeKeyUnique: unique("session_email_outbox_dedupe_key_unique").on(table.dedupeKey),
  dueIdx: index("session_email_outbox_due_idx").on(table.sendAt).where(sql`${table.sentAt} IS NULL AND ${table.gaveUpAt} IS NULL`),
  sessionIdx: index("session_email_outbox_session_idx").on(table.sessionId),
  sessionOrgFk: foreignKey({ name: "session_email_outbox_session_org_fk", columns: [table.sessionId, table.organizationId], foreignColumns: [trainingSessions.id, trainingSessions.organizationId] }),
  sentOrGaveUp: check("session_email_outbox_sent_or_gave_up", sql`${table.sentAt} IS NULL OR ${table.gaveUpAt} IS NULL`),
  orgIdx: index("session_email_outbox_org_idx").on(table.organizationId),
  athleteIdx: index("session_email_outbox_athlete_idx").on(table.athleteId),
}));
