-- Migration 0199: session schedule and program tables (AM-FEAT-038 PR 4)
--
-- Must match packages/shared/schema/tables/training-sessions.ts exactly (CI builds its DB with db:push); the meaning of
-- the tables and columns is documented there. tests/migrations/0199-session-tables.test.ts compares the two.
--   organization_id and athlete_id  ON DELETE CASCADE (deleteOrganization, deleteAthlete, hardDeleteUser)
--   who did it (created_by, ...)    ON DELETE SET NULL (the record outlives the actor)
--   other references                no action: a session that was ever booked, a program that ever had an enrollment
--                                   and a location in use cannot be deleted. They include organization_id, so a row
--                                   cannot point into another organization (except session_history.session_id, SET NULL)
--
-- program_enrollments_no_overlap is an exclusion constraint, which Drizzle cannot declare. It is created here and in
-- scripts/apply-cascade-triggers.sh (CI, after db:push). It needs btree_gist, a trusted extension (no superuser needed).
--
-- The number is provisional: renumber at merge if another branch lands 0199 first (file, `_down`, test
-- `0199-session-tables`, tracking row, the line in docs/MIGRATION_SYSTEM_REMEDIATION.md).
--
-- IDEMPOTENT: safe to run multiple times.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS session_locations (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  public_area TEXT NOT NULL,
  address TEXT NOT NULL,
  retired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT session_locations_id_org_unique UNIQUE (id, organization_id)
);
CREATE INDEX IF NOT EXISTS session_locations_org_idx ON session_locations (organization_id);

CREATE TABLE IF NOT EXISTS training_programs (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  weeks INTEGER NOT NULL,
  age_group TEXT NOT NULL,
  shown_publicly BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT training_programs_id_org_unique UNIQUE (id, organization_id),
  CONSTRAINT training_programs_weeks_positive CHECK (weeks > 0),
  CONSTRAINT training_programs_age_group_valid CHECK (age_group IN ('youth', 'adult')),
  CONSTRAINT training_programs_status_valid CHECK (status IN ('draft', 'published', 'retired'))
);
CREATE INDEX IF NOT EXISTS training_programs_org_idx ON training_programs (organization_id);

CREATE TABLE IF NOT EXISTS program_enrollments (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  program_id VARCHAR(36) NOT NULL,
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  ended_on DATE,
  end_reason TEXT,
  overrides TEXT[] NOT NULL DEFAULT '{}'::text[],
  enrolled_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT program_enrollments_id_org_unique UNIQUE (id, organization_id),
  CONSTRAINT program_enrollments_program_org_fk FOREIGN KEY (program_id, organization_id) REFERENCES training_programs(id, organization_id),
  CONSTRAINT program_enrollments_date_order CHECK (end_date > start_date),
  CONSTRAINT program_enrollments_ended_in_range CHECK (ended_on >= start_date AND ended_on <= end_date),
  CONSTRAINT program_enrollments_ended_complete CHECK ((ended_on IS NULL) = (end_reason IS NULL)),
  CONSTRAINT program_enrollments_end_reason_valid CHECK (end_reason IN ('removed_by_coach', 'left_organization', 'consent_revoked')),
  CONSTRAINT program_enrollments_overrides_valid CHECK (overrides <@ ARRAY['over_capacity', 'paused', 'no_parent_email']::text[])
);
CREATE INDEX IF NOT EXISTS program_enrollments_program_idx ON program_enrollments (program_id);
CREATE INDEX IF NOT EXISTS program_enrollments_athlete_idx ON program_enrollments (athlete_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'program_enrollments_no_overlap' AND conrelid = 'program_enrollments'::regclass) THEN
    ALTER TABLE program_enrollments ADD CONSTRAINT program_enrollments_no_overlap
      EXCLUDE USING gist (program_id WITH =, athlete_id WITH =, daterange(start_date, COALESCE(ended_on, end_date)) WITH &&);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS session_series (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  program_id VARCHAR(36) NOT NULL,
  day_of_week INTEGER NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  location_id VARCHAR(36) NOT NULL,
  spots INTEGER NOT NULL,
  starts_on DATE,
  ends_on DATE,
  replaces_series_id VARCHAR(36),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT session_series_id_org_unique UNIQUE (id, organization_id),
  CONSTRAINT session_series_program_org_fk FOREIGN KEY (program_id, organization_id) REFERENCES training_programs(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT session_series_location_org_fk FOREIGN KEY (location_id, organization_id) REFERENCES session_locations(id, organization_id),
  CONSTRAINT session_series_replaces_org_fk FOREIGN KEY (replaces_series_id, organization_id) REFERENCES session_series(id, organization_id),
  CONSTRAINT session_series_day_valid CHECK (day_of_week BETWEEN 0 AND 6),
  CONSTRAINT session_series_time_order CHECK (end_time > start_time),
  CONSTRAINT session_series_spots_positive CHECK (spots > 0),
  CONSTRAINT session_series_date_order CHECK (ends_on >= starts_on),
  CONSTRAINT session_series_replacement_has_start CHECK (replaces_series_id IS NULL OR starts_on IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS session_series_program_idx ON session_series (program_id);

CREATE TABLE IF NOT EXISTS session_standing_spots (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  enrollment_id VARCHAR(36) NOT NULL,
  series_id VARCHAR(36) NOT NULL,
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_date DATE NOT NULL,
  to_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT session_standing_spots_enrollment_org_fk FOREIGN KEY (enrollment_id, organization_id) REFERENCES program_enrollments(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT session_standing_spots_series_org_fk FOREIGN KEY (series_id, organization_id) REFERENCES session_series(id, organization_id),
  CONSTRAINT session_standing_spots_date_order CHECK (to_date >= from_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS session_standing_spots_one_open_uniq ON session_standing_spots (athlete_id, series_id) WHERE to_date IS NULL;
CREATE INDEX IF NOT EXISTS session_standing_spots_enrollment_idx ON session_standing_spots (enrollment_id);
CREATE INDEX IF NOT EXISTS session_standing_spots_series_idx ON session_standing_spots (series_id);

CREATE TABLE IF NOT EXISTS training_sessions (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  focus TEXT,
  age_group TEXT NOT NULL,
  location_id VARCHAR(36) NOT NULL,
  session_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  time_zone VARCHAR(64) NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL GENERATED ALWAYS AS ((session_date + start_time) AT TIME ZONE time_zone) STORED,
  ends_at TIMESTAMPTZ NOT NULL GENERATED ALWAYS AS ((session_date + end_time) AT TIME ZONE time_zone) STORED,
  spots INTEGER NOT NULL,
  booking_mode TEXT NOT NULL,
  hidden BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'draft',
  cancelled_at TIMESTAMPTZ,
  cancelled_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  program_id VARCHAR(36),
  series_id VARCHAR(36),
  series_week DATE,
  makeup_for_session_id VARCHAR(36),
  attendance_done_at TIMESTAMPTZ,
  attendance_done_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT training_sessions_id_org_unique UNIQUE (id, organization_id),
  CONSTRAINT training_sessions_location_org_fk FOREIGN KEY (location_id, organization_id) REFERENCES session_locations(id, organization_id),
  CONSTRAINT training_sessions_program_org_fk FOREIGN KEY (program_id, organization_id) REFERENCES training_programs(id, organization_id),
  CONSTRAINT training_sessions_series_org_fk FOREIGN KEY (series_id, organization_id) REFERENCES session_series(id, organization_id),
  CONSTRAINT training_sessions_makeup_org_fk FOREIGN KEY (makeup_for_session_id, organization_id) REFERENCES training_sessions(id, organization_id),
  CONSTRAINT training_sessions_time_order CHECK (end_time > start_time),
  CONSTRAINT training_sessions_spots_positive CHECK (spots > 0),
  CONSTRAINT training_sessions_age_group_valid CHECK (age_group IN ('youth', 'adult')),
  CONSTRAINT training_sessions_booking_mode_valid CHECK (booking_mode IN ('open', 'coach_assigned')),
  CONSTRAINT training_sessions_status_valid CHECK (status IN ('draft', 'published', 'cancelled')),
  CONSTRAINT training_sessions_cancelled_at CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT training_sessions_hidden_is_assigned CHECK (NOT hidden OR booking_mode = 'coach_assigned'),
  CONSTRAINT training_sessions_program_is_assigned CHECK (program_id IS NULL OR booking_mode = 'coach_assigned'),
  CONSTRAINT training_sessions_series_week_pair CHECK ((series_id IS NULL) = (series_week IS NULL)),
  CONSTRAINT training_sessions_series_week_monday CHECK (EXTRACT(ISODOW FROM series_week) = 1),
  CONSTRAINT training_sessions_series_needs_program CHECK (program_id IS NOT NULL OR (series_id IS NULL AND makeup_for_session_id IS NULL))
);
CREATE INDEX IF NOT EXISTS training_sessions_org_starts_idx ON training_sessions (organization_id, starts_at);
CREATE INDEX IF NOT EXISTS training_sessions_program_idx ON training_sessions (program_id);
CREATE UNIQUE INDEX IF NOT EXISTS training_sessions_series_week_uniq ON training_sessions (series_id, series_week);
CREATE UNIQUE INDEX IF NOT EXISTS training_sessions_makeup_uniq ON training_sessions (makeup_for_session_id);

CREATE TABLE IF NOT EXISTS session_bookings (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  session_id VARCHAR(36) NOT NULL,
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enrollment_id VARCHAR(36),
  status TEXT NOT NULL DEFAULT 'active',
  booked_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  booked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  overrides TEXT[] NOT NULL DEFAULT '{}'::text[],
  ended_at TIMESTAMPTZ,
  ended_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  end_reason TEXT,
  checked_in_at TIMESTAMPTZ,
  checked_in_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT session_bookings_session_org_fk FOREIGN KEY (session_id, organization_id) REFERENCES training_sessions(id, organization_id),
  CONSTRAINT session_bookings_enrollment_org_fk FOREIGN KEY (enrollment_id, organization_id) REFERENCES program_enrollments(id, organization_id),
  CONSTRAINT session_bookings_status_valid CHECK (status IN ('active', 'ended')),
  CONSTRAINT session_bookings_ended_complete CHECK ((status = 'ended') = (ended_at IS NOT NULL) AND (status = 'ended') = (end_reason IS NOT NULL)),
  CONSTRAINT session_bookings_end_reason_valid CHECK (end_reason IN ('cancelled_by_family', 'session_cancelled', 'removed_by_coach', 'times_changed', 'left_organization', 'consent_revoked')),
  CONSTRAINT session_bookings_overrides_valid CHECK (overrides <@ ARRAY['over_capacity', 'paused', 'no_parent_email']::text[])
);
CREATE UNIQUE INDEX IF NOT EXISTS session_bookings_one_active_uniq ON session_bookings (session_id, athlete_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS session_bookings_session_idx ON session_bookings (session_id);
CREATE INDEX IF NOT EXISTS session_bookings_athlete_idx ON session_bookings (athlete_id);
CREATE INDEX IF NOT EXISTS session_bookings_enrollment_idx ON session_bookings (enrollment_id);

CREATE TABLE IF NOT EXISTS session_history (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id VARCHAR(36) NOT NULL,
  athlete_id VARCHAR(36) REFERENCES users(id) ON DELETE CASCADE,
  session_id VARCHAR(36) REFERENCES training_sessions(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  earlier_values JSONB,
  new_values JSONB,
  actor_type TEXT NOT NULL,
  actor_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT session_history_entity_type_valid CHECK (entity_type IN ('location', 'program', 'weekly_time', 'session', 'enrollment', 'standing_spot', 'booking', 'athlete_settings', 'waiver')),
  CONSTRAINT session_history_actor_type_valid CHECK (actor_type IN ('family', 'coach', 'email_link', 'system')),
  CONSTRAINT session_history_athlete_named CHECK (entity_type IN ('location', 'program', 'weekly_time', 'session') OR athlete_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS session_history_entity_idx ON session_history (entity_id);
CREATE INDEX IF NOT EXISTS session_history_athlete_idx ON session_history (athlete_id);
CREATE INDEX IF NOT EXISTS session_history_session_idx ON session_history (session_id);

CREATE TABLE IF NOT EXISTS session_athlete_settings (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  paused_at TIMESTAMPTZ,
  paused_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  coach_set_group TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT session_athlete_settings_group_valid CHECK (coach_set_group IN ('youth', 'adult'))
);
CREATE UNIQUE INDEX IF NOT EXISTS session_athlete_settings_org_athlete_uniq ON session_athlete_settings (organization_id, athlete_id);
CREATE INDEX IF NOT EXISTS session_athlete_settings_athlete_idx ON session_athlete_settings (athlete_id);

CREATE TABLE IF NOT EXISTS athlete_safety_info (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emergency_contact_name TEXT,
  emergency_contact_phone VARCHAR(30),
  medical_notes TEXT,
  updated_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS athlete_safety_info_org_athlete_uniq ON athlete_safety_info (organization_id, athlete_id);
CREATE INDEX IF NOT EXISTS athlete_safety_info_athlete_idx ON athlete_safety_info (athlete_id);

CREATE TABLE IF NOT EXISTS waiver_records (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signer_name TEXT NOT NULL,
  signed_on DATE NOT NULL,
  waiver_version INTEGER NOT NULL,
  copy_location TEXT NOT NULL,
  marked_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT waiver_records_version_positive CHECK (waiver_version >= 1)
);
CREATE INDEX IF NOT EXISTS waiver_records_athlete_org_idx ON waiver_records (athlete_id, organization_id);

CREATE TABLE IF NOT EXISTS session_email_outbox (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id VARCHAR(36),
  recipient_email TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload JSONB,
  send_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  gave_up_at TIMESTAMPTZ,
  dedupe_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT session_email_outbox_session_org_fk FOREIGN KEY (session_id, organization_id) REFERENCES training_sessions(id, organization_id),
  CONSTRAINT session_email_outbox_sent_or_gave_up CHECK (sent_at IS NULL OR gave_up_at IS NULL),
  CONSTRAINT session_email_outbox_dedupe_key_unique UNIQUE (dedupe_key)
);
CREATE INDEX IF NOT EXISTS session_email_outbox_due_idx ON session_email_outbox (send_at) WHERE sent_at IS NULL AND gave_up_at IS NULL;
CREATE INDEX IF NOT EXISTS session_email_outbox_session_idx ON session_email_outbox (session_id);
CREATE INDEX IF NOT EXISTS session_email_outbox_org_idx ON session_email_outbox (organization_id);
CREATE INDEX IF NOT EXISTS session_email_outbox_athlete_idx ON session_email_outbox (athlete_id);
