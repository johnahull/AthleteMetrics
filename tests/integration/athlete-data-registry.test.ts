/**
 * Where data about an athlete is stored, and what the four data paths do with each place: privacy deletion, privacy
 * export, profile merge and athlete delete. A new table or column that names a person fails here until it is listed.
 *
 * This test only classifies. It does not run the four paths, so an entry must say what the code really does:
 *   YES          the path covers the whole place
 *   gap('C3')    not covered, or only in part; the named PR closes it, replaces the entry and adds a test of the behavior
 *   no('why')    left out on purpose
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect } from 'vitest';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import * as schema from '@shared/schema';
import { userColumns } from '../../scripts/clean-orphan-rows';

type Answer = 'yes' | { gap: string } | { no: string };
type Paths = [deletion: Answer, dataExport: Answer, merge: Answer, athleteDelete: Answer];

const YES = 'yes';
/** `pr` is a PR of the child privacy plan, or 'none yet' */
const gap = (pr: 'C2a' | 'C3' | 'C4' | 'C7' | 'none yet') => ({ gap: pr });
const no = (why: string) => ({ no: why });

const SECRET = no('credentials are never exported');
const SETTINGS = no('delivery settings and messages, not in the export');
const INTERNAL_ID = no('internal id only');
const KEPT = no('kept');
const AUDIT = no('audit record, kept as written');

/** Columns whose row is about the person named there. */
const ABOUT: Record<string, Paths> = {
  'account_linking_tokens.user_id': [gap('C2a'), SECRET, YES, YES],
  'api_tokens.user_id': [gap('C2a'), SECRET, gap('C4'), YES],
  'athlete_form_reviews.athlete_id': [YES, YES, YES, YES],
  'athlete_notes.athlete_id': [YES, YES, YES, YES],
  'athlete_profiles.user_id': [YES, gap('C3'), YES, YES],
  'athlete_safety_info.athlete_id': [YES, YES, YES, YES],
  'email_verification_tokens.user_id': [gap('C2a'), SECRET, YES, YES],
  'evaluation_requests.athlete_id': [YES, YES, YES, YES],
  'event_invitations.user_id': [YES, gap('C3'), YES, YES],
  'event_registrations.user_id': [YES, gap('C3'), YES, gap('C7')],
  'global_athlete_claims.global_athlete_id': [gap('C2a'), gap('C3'), gap('C4'), gap('C7')],
  'goals.user_id': [YES, gap('C3'), YES, YES],
  'invitations.accepted_by': [gap('C2a'), gap('C3'), gap('C4'), gap('C7')], // athlete invitations only; for staff it says who accepted
  'invitations.player_id': [gap('C2a'), gap('C3'), YES, YES],
  'measurements.global_athlete_id': [YES, INTERNAL_ID, gap('C4'), YES],
  'measurements.user_id': [YES, gap('C3'), gap('C4'), YES],
  'membership_requests.user_id': [YES, YES, YES, YES],
  'notification_history.user_id': [YES, SETTINGS, gap('C4'), YES],
  'notification_preferences.user_id': [YES, SETTINGS, YES, YES],
  'parent_athlete_links.athlete_user_id': [YES, gap('C3'), gap('C4'), YES],
  'parent_link_requests.athlete_user_id': [gap('C2a'), gap('C3'), gap('C4'), YES],
  'password_reset_tokens.user_id': [gap('C2a'), SECRET, gap('C4'), YES],
  'program_enrollments.athlete_id': [YES, YES, YES, YES],
  'push_subscriptions.user_id': [YES, SETTINGS, YES, YES],
  'report_shares.athlete_id': [YES, gap('C3'), YES, YES],
  'session.user_id': [YES, SECRET, YES, YES], // signed out in all paths
  'session_athlete_settings.athlete_id': [YES, YES, YES, YES],
  'session_bookings.athlete_id': [YES, YES, YES, YES],
  'session_email_outbox.athlete_id': [YES, no('kind, dates and the message of a coach; not the recipient or cancel link'), YES, YES],
  'session_history.athlete_id': [YES, YES, YES, YES],
  'session_standing_spots.athlete_id': [YES, YES, YES, YES],
  'sprint_fv_profiles.user_id': [gap('C2a'), gap('C3'), gap('C4'), gap('C7')],
  'user_achievements.user_id': [YES, gap('C3'), gap('C4'), YES],
  'user_global_athlete_links.global_athlete_id': [YES, INTERNAL_ID, YES, YES],
  'user_global_athlete_links.user_id': [YES, INTERNAL_ID, YES, YES],
  'user_organizations.user_id': [YES, gap('C3'), YES, YES],
  'user_teams.user_id': [YES, gap('C3'), YES, YES],
  'waiver_records.athlete_id': [YES, YES, YES, YES],
  'wellness_responses.user_id': [YES, no('dates and team only, not the answers'), YES, gap('C7')],
};

/** Columns whose row a privacy deletion keeps on purpose: waivers, consents and audit records. */
const RETAINED: Record<string, Paths> = {
  'audit_logs.user_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  'coppa_audit_log.athlete_user_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  'data_deletion_requests.athlete_user_id': [AUDIT, AUDIT, gap('C4'), AUDIT],
  'data_export_requests.athlete_user_id': [AUDIT, AUDIT, gap('C4'), AUDIT],
  'global_athlete_audit_log.global_athlete_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  'parental_consents.athlete_user_id': [no('revoked, kept as proof'), gap('C3'), gap('C4'), no('deleted by the foreign key')],
  'security_events.user_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  'waiver_submissions.athlete_user_id': [KEPT, gap('C3'), gap('C4'), KEPT],
};

/** Columns that say who did something, or who else is involved. The row is not about them. */
const ACTOR = [
  'athlete_form_reviews.author_id',
  'athlete_notes.author_id',
  'athlete_safety_info.updated_by',
  'benchmark_sets.created_by',
  'coppa_audit_log.actor_user_id',
  'custom_benchmarks.created_by',
  'custom_org_metrics.created_by',
  'data_deletion_requests.processed_by',
  'eval_battery_templates.created_by',
  'evaluation_requests.invited_by',
  'event_freeze_overrides.overridden_by',
  'event_invitations.cancelled_by',
  'event_invitations.invited_by',
  'event_registrations.approved_by',
  'event_registrations.checked_in_by',
  'event_registrations.declined_by',
  'events.created_by',
  'events.frozen_by',
  'events.results_published_by',
  'global_athlete_audit_log.actor_id',
  'global_athletes.created_by',
  'import_batches.committed_by',
  'import_batches.created_by',
  'import_batches.rolled_back_by',
  'invitations.cancelled_by',
  'invitations.invited_by',
  'measurements.submitted_by',
  'measurements.verified_by',
  'membership_requests.processed_by',
  'org_eval_report_settings.updated_by',
  'org_notification_settings.updated_by',
  'organizations.mcp_notice_accepted_by',
  'parent_athlete_links.parent_user_id',
  'parent_link_requests.parent_user_id',
  'parent_link_requests.processed_by',
  'program_enrollments.enrolled_by',
  'report_shares.shared_by',
  'report_snapshots.created_by',
  'report_snapshots.revoked_by',
  'report_templates.created_by',
  'reports.created_by',
  'session_athlete_settings.paused_by',
  'session_bookings.booked_by',
  'session_bookings.checked_in_by',
  'session_bookings.ended_by',
  'session_history.actor_id',
  'site_benchmarks.created_by',
  'site_metric_explanations.updated_by',
  'site_metrics.created_by',
  'site_positions.created_by',
  'site_settings.updated_by',
  'site_sports.created_by',
  'sprint_fv_profiles.submitted_by',
  'training_programs.created_by',
  'training_sessions.attendance_done_by',
  'training_sessions.cancelled_by',
  'training_sessions.created_by',
  'user_global_athlete_links.confirmed_by',
  'user_global_athlete_links.proposed_by',
  'waiver_records.marked_by',
  'waiver_records.voided_by',
  'wellness_requests.requested_by',
  'wellness_schedules.created_by',
  'wellness_templates.created_by',
];

/** Places that no column search can find. The key starts with table.column; the text after it tells two uses apart. */
const BY_HAND: Record<string, Paths> = {
  'athlete_form_reviews.has_image (the image in the bucket)': [YES, no('named in the export, sent on request'), YES, YES],
  'evaluation_refund_checks.contact_email': [YES, YES, no('follows the address'), no('a sibling may share the address')],
  'evaluation_requests.known_matches': [INTERNAL_ID, INTERNAL_ID, no('a hint for the coach, checked again on use'), INTERNAL_ID],
  'event_invitations.email (no account yet)': [gap('none yet'), gap('none yet'), gap('none yet'), gap('none yet')],
  'global_athletes.id': [gap('C2a'), gap('C3'), gap('C4'), gap('C7')],
  'import_batches.parsed_preview': [gap('none yet'), gap('none yet'), gap('none yet'), gap('none yet')],
  'invitations.email (no account yet)': [gap('none yet'), gap('none yet'), gap('none yet'), gap('none yet')],
  'report_snapshots.snapshot_data (team)': [gap('C2a'), no('holds the results of other athletes'), gap('C4'), gap('C7')],
  'reports.config (eval)': [YES, YES, gap('C4'), gap('C7')],
  'reports.config (individual)': [gap('C2a'), gap('C3'), YES, gap('C7')],
  'session_cancel_tokens.booking_id': [YES, SECRET, YES, YES],
  'users.id': [gap('C2a'), gap('C3'), gap('C4'), YES],
  'wellness_requests.target_athlete_ids': [INTERNAL_ID, INTERNAL_ID, YES, INTERNAL_ID],
  'wellness_schedules.target_athlete_ids': [INTERNAL_ID, INTERNAL_ID, YES, INTERNAL_ID],
};

/** The `users` row stays after a privacy deletion, so its columns count one by one: [deletion, export]. */
const USER_PERSONAL: Record<string, [deletion: Answer, dataExport: Answer]> = {
  username: [YES, gap('C3')],
  emails: [YES, YES],
  first_name: [YES, YES],
  last_name: [YES, YES],
  full_name: [YES, YES],
  birth_date: [YES, YES],
  birth_year: [YES, gap('C3')],
  graduation_year: [gap('C2a'), gap('C3')],
  school: [YES, gap('C3')],
  phone_numbers: [YES, gap('C3')],
  sports: [YES, YES],
  positions: [YES, gap('C3')],
  height: [YES, gap('C3')],
  weight: [YES, gap('C3')],
  gender: [gap('C2a'), gap('C3')],
  google_id: [YES, INTERNAL_ID],
  apple_id: [YES, INTERNAL_ID],
  oauth_email: [YES, gap('C3')],
  parent_email: [YES, YES],
  is_minor: [no('kept with the consent status'), YES],
  coppa_status: [no('says that consent was withdrawn'), YES],
};

/** Sign-in state, flags and dates of the account. */
const USER_ACCOUNT = [
  'id', 'password', 'mfa_enabled', 'mfa_secret', 'backup_codes', 'last_login_at', 'login_attempts', 'locked_until',
  'is_email_verified', 'requires_password_change', 'password_changed_at', 'oauth_provider', 'oauth_email_verified',
  'last_auth_method', 'account_linked_at', 'is_site_admin', 'is_active', 'deleted_at', 'show_peer_comparisons',
  'peer_comparison_consented_at', 'has_completed_onboarding', 'legal_accepted_at', 'legal_accepted_version',
  'parent_consent_id', 'coppa_consent_confirmed_at', 'created_at',
];

/** Tables that hold no data about a person. */
const NO_PERSON = [
  'achievement_definitions', 'benchmark_set_items', 'event_metrics', 'organization_benchmark_sets', 'organization_benchmarks',
  'organization_metrics', 'peer_percentile_cache', 'report_benchmarks', 'session_locations', 'session_series',
  'session_settings', 'teams',
];

const HOW_TO_FIX = `Not listed in tests/integration/athlete-data-registry.test.ts. Is the row about an athlete? Then handle it in
  packages/api/services/coppa-deletion-service.ts, coppa-export-service.ts and profile-merge-service.ts,
  and deleteAthlete in packages/api/storage.ts,
and list it with what each path really does. Without a foreign key to users, also add it to hasOtherData in
packages/api/services/evaluation-account-cleanup.ts.`;

const LISTED = [...Object.keys(ABOUT), ...Object.keys(RETAINED), ...ACTOR];
const tables = new Map((Object.values(schema) as unknown[]).filter((t): t is PgTable => is(t, PgTable))
  .map(getTableConfig).map((t) => [t.name, t.columns.map((c) => c.name)]));
const tableOf = (place: string) => place.split('.')[0];
const missingFrom = (listed: string[], found: string[]) => found.filter((name) => !listed.includes(name));

describe('athlete data registry', () => {
  it('lists every column that names a person, once', () => {
    const columns = userColumns().map((c) => c.name);
    expect(columns).toContain('measurements.user_id');
    expect(missingFrom(LISTED, columns), HOW_TO_FIX).toEqual([]);
    expect(missingFrom(columns, LISTED), 'Listed, but no longer in the schema').toEqual([]);
    expect(LISTED.filter((name, i) => LISTED.indexOf(name) !== i), 'Listed twice').toEqual([]);
  });

  it('notices a column that is taken out of the lists', () => {
    const columns = userColumns().map((c) => c.name);
    for (const name of LISTED) expect(missingFrom(LISTED.filter((l) => l !== name), columns)).toEqual([name]);
  });

  it('lists every table', () => {
    const listed = [...LISTED, ...Object.keys(BY_HAND)].map(tableOf);
    expect(missingFrom([...listed, ...NO_PERSON], [...tables.keys()]), HOW_TO_FIX).toEqual([]);
    expect(NO_PERSON.filter((name) => !tables.has(name) || listed.includes(name)), 'In NO_PERSON by mistake').toEqual([]);
  });

  it('lists every place found by hand under a column that exists', () => {
    const wrong = Object.keys(BY_HAND).filter((place) => {
      const [table, column] = place.split(' ')[0].split('.');
      return !tables.get(table)?.includes(column);
    });
    expect(wrong).toEqual([]);
  });

  it('does not treat a table with contact details or a birth date as one without data about a person', () => {
    const withData = new Set([...Object.keys(ABOUT), ...Object.keys(RETAINED), ...Object.keys(BY_HAND)].map(tableOf));
    const found = [...tables].filter(([, columns]) => columns.some((c) => /(^|_)(emails?|phone|phone_numbers|birth_date|birth_year|first_name|last_name)$/.test(c)));
    expect(found.map(([name]) => name).filter((name) => !withData.has(name)), HOW_TO_FIX)
      .toEqual(['organizations']); // the contact address of the organization
  });

  it('lists every column of the users row', () => {
    const listed = [...Object.keys(USER_PERSONAL), ...USER_ACCOUNT];
    expect([...listed].sort(), HOW_TO_FIX).toEqual([...tables.get('users')!].sort());
  });

  it('agrees with the orphan script: only rows about a person may go with that person', () => {
    const goes = new Set(userColumns().filter((c) => c.keep === undefined).map((c) => c.name));
    // The parent's request to be linked goes with the parent's own account
    expect(ACTOR.filter((name) => goes.has(name))).toEqual(['parent_link_requests.parent_user_id']);
    expect(Object.keys(RETAINED).filter((name) => goes.has(name))).toEqual([]);
  });
});
