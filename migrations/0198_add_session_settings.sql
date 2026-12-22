-- Migration 0198: session_settings (AM-FEAT-038, PR 3)
--
-- Organization settings for the session schedule: the Sessions and public page switches (both off by default), the
-- public link name, time zone, contact details, three messages, and the waiver link and versions. One row per
-- organization, created on the first save. CASCADE on organization delete.
-- Must match packages/shared/schema/tables/session-settings.ts (CI builds its DB with db:push).
--
-- The number is provisional: renumber at merge if another branch lands 0198 first (file, `_down`, test, tracking row,
-- the line in docs/MIGRATION_SYSTEM_REMEDIATION.md). 0197 is reserved for another branch.
--
-- IDEMPOTENT: safe to run multiple times.

CREATE TABLE IF NOT EXISTS session_settings (
  organization_id VARCHAR(36) PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  sessions_enabled BOOLEAN NOT NULL DEFAULT false,
  public_page_enabled BOOLEAN NOT NULL DEFAULT false,
  public_slug VARCHAR(60),
  time_zone VARCHAR(64),
  website_url TEXT,
  contact_number VARCHAR(30),
  intro_sentence VARCHAR(200),
  message_new_visitor VARCHAR(200) NOT NULL DEFAULT 'Not training with us yet? Start with an evaluation.',
  message_full VARCHAR(200) NOT NULL DEFAULT 'This session is full. Text us about other times.',
  message_empty VARCHAR(200) NOT NULL DEFAULT 'New sessions are posted here. Start with an evaluation.',
  evaluation_url TEXT,
  waiver_url TEXT,
  waiver_required BOOLEAN NOT NULL DEFAULT false,
  waiver_current_version INTEGER NOT NULL DEFAULT 1,
  waiver_oldest_accepted_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT session_settings_public_slug_unique UNIQUE (public_slug),
  CONSTRAINT session_settings_waiver_versions_valid CHECK (waiver_oldest_accepted_version >= 1 AND waiver_oldest_accepted_version <= waiver_current_version),
  CONSTRAINT session_settings_enabled_needs_time_zone CHECK (NOT sessions_enabled OR time_zone IS NOT NULL),
  CONSTRAINT session_settings_public_needs_slug CHECK (NOT public_page_enabled OR public_slug IS NOT NULL)
);
