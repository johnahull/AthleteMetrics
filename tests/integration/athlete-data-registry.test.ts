/**
 * Where data about an athlete is stored, and what the four data paths do with each place: privacy deletion, privacy
 * export, profile merge and athlete delete. A new one of these fails here until it is listed:
 *   - a table
 *   - a column that userColumns() finds: a foreign key to users or global_athletes, or a name like athlete_id or created_by
 *   - a column that holds a list of athlete or user ids, contact details, a person's name or a birth date
 *   - a JSON column, except in the configuration tables of CONFIG_TABLES
 *   - a column of the users row
 * Not found: other text columns (a note, a title, JSON stored as text), a new key inside a listed JSON column, and a new
 * column that an export with a fixed column list leaves out. Those need a reader.
 *
 * This test only classifies. It does not run the four paths, so an entry must say what the code really does:
 *   YES          the path covers the whole place; for the deletion and the export, on every account of the athlete (accountCluster).
 *                An export never has tokens, hashes, IP addresses, file links or the address of another parent
 *   gap('C4')    not covered, or only in part; the named PR closes it, replaces the entry and adds a test of the behavior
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
const gap = (pr: 'none yet') => ({ gap: pr });
const no = (why: string) => ({ no: why });

const SECRET = no('credentials are never exported');
const SETTINGS = no('delivery settings and messages, not in the export');
const INTERNAL_ID = no('internal id only');
const WAIVER = no('owner decision: waiver submissions are kept (legal exception); how long is an open question');
const AUDIT = no('audit record, kept as written');

/** Columns whose row is about the person named there. */
const ABOUT: Record<string, Paths> = {
  'account_linking_tokens.user_id': [YES, SECRET, YES, YES],
  'api_tokens.user_id': [YES, SECRET, YES, YES],
  'athlete_form_reviews.athlete_id': [YES, YES, YES, YES],
  'athlete_notes.athlete_id': [YES, YES, YES, YES],
  'athlete_profiles.user_id': [YES, YES, YES, YES],
  'athlete_safety_info.athlete_id': [YES, YES, YES, YES],
  'email_verification_tokens.user_id': [YES, SECRET, YES, YES],
  'evaluation_requests.athlete_id': [YES, YES, YES, YES],
  'event_invitations.user_id': [YES, YES, YES, YES],
  'event_registrations.user_id': [YES, YES, YES, YES],
  // Export: only claims that the athlete made
  'global_athlete_claims.global_athlete_id': [YES, YES, YES, YES],
  'goals.user_id': [YES, YES, YES, YES],
  // Athlete invitations only; for staff it says who accepted
  'invitations.accepted_by': [YES, YES, YES, YES],
  'invitations.player_id': [YES, YES, YES, YES],
  'measurements.global_athlete_id': [YES, INTERNAL_ID, YES, YES],
  'measurements.user_id': [YES, YES, YES, YES],
  'membership_requests.user_id': [YES, YES, YES, YES],
  'notification_history.user_id': [YES, SETTINGS, YES, YES],
  'notification_preferences.user_id': [YES, SETTINGS, YES, YES],
  'parent_athlete_links.athlete_user_id': [YES, YES, YES, YES],
  'parent_link_requests.athlete_user_id': [YES, YES, YES, YES],
  'password_reset_tokens.user_id': [YES, SECRET, YES, YES],
  'program_enrollments.athlete_id': [YES, YES, YES, YES],
  'push_subscriptions.user_id': [YES, SETTINGS, YES, YES],
  // Export: not a share of a report about another athlete
  'report_shares.athlete_id': [YES, YES, YES, YES],
  'session.user_id': [YES, SECRET, YES, YES], // signed out in all paths
  'session_athlete_settings.athlete_id': [YES, YES, YES, YES],
  'session_bookings.athlete_id': [YES, YES, YES, YES],
  'session_email_outbox.athlete_id': [YES, no('kind, dates and the message of a coach; not the recipient or cancel link'), YES, YES],
  'session_history.athlete_id': [YES, YES, YES, YES],
  'session_standing_spots.athlete_id': [YES, YES, YES, YES],
  'sprint_fv_profiles.user_id': [YES, YES, YES, YES],
  'user_achievements.user_id': [YES, YES, YES, YES],
  'user_global_athlete_links.global_athlete_id': [YES, INTERNAL_ID, YES, YES],
  'user_global_athlete_links.user_id': [YES, INTERNAL_ID, YES, YES],
  'user_organizations.user_id': [YES, YES, YES, YES],
  'user_teams.user_id': [YES, YES, YES, YES],
  'waiver_records.athlete_id': [YES, YES, YES, YES],
  'wellness_responses.user_id': [YES, no('dates and team only, not the answers'), YES, YES],
};

/** Columns whose row a privacy deletion keeps on purpose: waivers, consents and audit records. */
const RETAINED: Record<string, Paths> = {
  'audit_logs.user_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  'coppa_audit_log.athlete_user_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  'data_deletion_requests.athlete_user_id': [AUDIT, AUDIT, YES, AUDIT],
  'data_export_requests.athlete_user_id': [AUDIT, AUDIT, YES, AUDIT],
  'global_athlete_audit_log.global_athlete_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  'parental_consents.athlete_user_id': [no('revoked, kept as proof'), YES, YES, no('deleted by the foreign key')],
  'security_events.user_id': [AUDIT, AUDIT, AUDIT, AUDIT],
  // Export: only the id and dates of one with another first name or birth date than the athlete's
  'waiver_submissions.athlete_user_id': [WAIVER, YES, YES, WAIVER],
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

/** Places where the row does not name the athlete in a column of its own. The key starts with table.column; the text after it tells two uses apart. */
const BY_HAND: Record<string, Paths> = {
  'athlete_form_reviews.has_image (the image in the bucket)': [YES, no('named in the export, sent on request'), YES, YES],
  'evaluation_refund_checks.contact_email': [YES, YES, no('found by an address that a moved consent, request or parent link proves; the proof of the merged account itself does not move'), no('a sibling may share the address')],
  'evaluation_requests.contact_email (no account yet)': [YES, YES, no('found by the proven address, first name and birth date; names no account'), YES],
  'evaluation_requests.known_matches': [INTERNAL_ID, INTERNAL_ID, no('a hint for the coach, checked again on use'), INTERNAL_ID],
  'event_invitations.email (no account yet)': [gap('none yet'), gap('none yet'), gap('none yet'), gap('none yet')],
  // Export: not one that is shared with another account and has another name
  'global_athletes.id': [YES, YES, YES, YES],
  'import_batches.parsed_preview': [gap('none yet'), gap('none yet'), gap('none yet'), gap('none yet')],
  'invitations.email (no account yet)': [gap('none yet'), gap('none yet'), gap('none yet'), gap('none yet')],
  'notification_history.data (athlete ids in the digest of a coach)': [gap('none yet'), INTERNAL_ID, gap('none yet'), gap('none yet')],
  'report_snapshots.snapshot_data (team)': [YES, no('holds the results of other athletes'), YES, YES],
  'reports.config (eval)': [YES, YES, YES, YES],
  // Older rows name the athlete only in config.athleteIds[0], which the two deletions, the export and the merge read
  'reports.config (individual)': [YES, YES, YES, YES],
  'reports.config (individual, older rows about several athletes)': [no('holds the id only; counted in the audit entry'), no('id and date only: the name and notes can be about the others'), YES, no('holds the id only')],
  'session_cancel_tokens.booking_id': [YES, SECRET, YES, YES],
  'users.id': [YES, YES, no('the target takes the child status and emails it lacks; the merged account stays, soft-deleted, for repair'), YES],
  'waiver_submissions.athlete_email (not matched to an account)': [WAIVER, YES, no('names no account'), WAIVER],
  'wellness_requests.target_athlete_ids': [INTERNAL_ID, INTERNAL_ID, YES, INTERNAL_ID],
  'wellness_schedules.target_athlete_ids': [INTERNAL_ID, INTERNAL_ID, YES, INTERNAL_ID],
};

/** The `users` row stays after a privacy deletion, so its columns count one by one: [deletion, export]. */
const USER_PERSONAL: Record<string, [deletion: Answer, dataExport: Answer]> = {
  username: [YES, YES],
  emails: [YES, YES],
  first_name: [YES, YES],
  last_name: [YES, YES],
  full_name: [YES, YES],
  birth_date: [YES, YES],
  birth_year: [YES, YES],
  graduation_year: [YES, YES],
  school: [YES, YES],
  phone_numbers: [YES, YES],
  sports: [YES, YES],
  positions: [YES, YES],
  height: [YES, YES],
  weight: [YES, YES],
  gender: [YES, YES],
  google_id: [YES, INTERNAL_ID],
  apple_id: [YES, INTERNAL_ID],
  oauth_email: [YES, YES],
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

/** Columns with personal data that go where their row goes: the entry of the row's person above covers them. */
const WITH_THE_ROW = [
  'account_linking_tokens.provider_email',
  'athlete_profiles.emergency_contact',
  'athlete_safety_info.emergency_contact_name',
  'athlete_safety_info.emergency_contact_phone',
  'coppa_audit_log.actor_email',
  'data_deletion_requests.requested_by_email',
  'data_export_requests.requested_by_email',
  'email_verification_tokens.email',
  'evaluation_requests.athlete_first_name',
  'evaluation_requests.athlete_last_name',
  'evaluation_requests.birth_date',
  'evaluation_requests.contact_phone',
  'evaluation_requests.parent_first_name',
  'evaluation_requests.parent_last_name',
  'event_registrations.user_full_name_snapshot',
  'global_athlete_audit_log.details',
  'global_athlete_claims.claimed_email',
  'global_athletes.birth_date',
  'global_athletes.canonical_first_name',
  'global_athletes.canonical_full_name',
  'global_athletes.canonical_last_name',
  'global_athletes.primary_email',
  'global_athletes.verified_emails',
  'invitations.birth_date',
  'invitations.first_name',
  'invitations.last_name',
  'invitations.parent_email',
  'measurements.calculation_metadata',
  'parent_athlete_links.parent_email',
  'parental_consents.parent_email',
  'reports.coach_notes',
  'reports.result_notes',
  'session.sess',
  'session_email_outbox.payload',
  'session_email_outbox.recipient_email',
  'session_history.earlier_values',
  'session_history.new_values',
  'sprint_fv_profiles.analysis_json',
  'sprint_fv_profiles.fit_residuals',
  'sprint_fv_profiles.split_times_json',
  'user_achievements.metadata',
  'waiver_records.signer_name',
  'waiver_submissions.athlete_birth_date',
  'waiver_submissions.athlete_first_name',
  'waiver_submissions.athlete_last_name',
  'waiver_submissions.parent_email',
  'waiver_submissions.parent_name',
  'waiver_submissions.parent_phone',
  'waiver_submissions.raw_payload',
  'wellness_responses.responses',
  'wellness_responses.user_full_name',
];

/** Contact details and JSON that are not about an athlete. */
const NOT_ABOUT_AN_ATHLETE = [
  'event_freeze_overrides.details', // nothing writes this table
  'organizations.coppa_contact_email',
  'session_settings.contact_number',
];

/** Tables whose JSON columns hold configuration. */
const CONFIG_TABLES = [
  'custom_org_metrics', 'eval_battery_templates', 'org_eval_report_settings', 'organizations', 'peer_percentile_cache',
  'report_templates', 'site_benchmarks', 'site_metrics', 'site_settings', 'wellness_templates',
];

const PERSONAL_NAME = /(^|_)(athlete|user)_ids$|(^|_)(emails?|phone|phone_numbers?|contact_number|birth_date|birth_year|emergency_contact|(first|last|full|parent|signer|contact)_name)(_snapshot)?$/;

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
packages/api/services/evaluation-account-cleanup.ts and to NO_FOREIGN_KEY in scripts/clean-orphan-rows.ts.`;

const LISTED = [...Object.keys(ABOUT), ...Object.keys(RETAINED), ...ACTOR];
const tables = new Map((Object.values(schema) as unknown[]).filter((t): t is PgTable => is(t, PgTable))
  .map(getTableConfig).map((t) => [t.name, t.columns.map((c) => ({ name: c.name, json: c.getSQLType().startsWith('json') }))]));
const columnOf = (place: string) => place.split(' ')[0];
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

  it('lists every table', () => {
    const listed = [...LISTED, ...Object.keys(BY_HAND)].map(tableOf);
    expect(missingFrom([...listed, ...NO_PERSON], [...tables.keys()]), HOW_TO_FIX).toEqual([]);
    expect(NO_PERSON.filter((name) => !tables.has(name) || listed.includes(name)), 'In NO_PERSON by mistake').toEqual([]);
  });

  it('lists every column with personal data or JSON', () => {
    const found = [...tables].filter(([table]) => table !== 'users').flatMap(([table, columns]) => columns
      .filter((c) => PERSONAL_NAME.test(c.name) || (c.json && !CONFIG_TABLES.includes(table)))
      .map((c) => `${table}.${c.name}`));
    expect(missingFrom([...Object.keys(BY_HAND).map(columnOf), ...WITH_THE_ROW, ...NOT_ABOUT_AN_ATHLETE], found), HOW_TO_FIX).toEqual([]);
    expect(missingFrom(found, [...WITH_THE_ROW, ...NOT_ABOUT_AN_ATHLETE]), 'Listed, but not found in the schema').toEqual([]);
  });

  it('has an entry for the row of every column that goes with its row', () => {
    const rows = [...Object.keys(ABOUT), ...Object.keys(RETAINED), ...Object.keys(BY_HAND)].map(tableOf);
    expect(WITH_THE_ROW.filter((name) => !rows.includes(tableOf(name)))).toEqual([]);
  });

  it('lists every place found by hand under a column that exists', () => {
    const existing = [...tables].flatMap(([table, columns]) => columns.map((c) => `${table}.${c.name}`));
    expect(missingFrom(existing, Object.keys(BY_HAND).map(columnOf))).toEqual([]);
  });

  it('lists every column of the users row', () => {
    const listed = [...Object.keys(USER_PERSONAL), ...USER_ACCOUNT];
    expect([...listed].sort(), HOW_TO_FIX).toEqual(tables.get('users')?.map((c) => c.name).sort());
  });

  it('agrees with the orphan script: only rows about a person may go with that person', () => {
    const goes = new Set(userColumns().filter((c) => c.keep === undefined).map((c) => c.name));
    // The parent's request to be linked goes with the parent's own account
    expect(ACTOR.filter((name) => goes.has(name))).toEqual(['parent_link_requests.parent_user_id']);
    expect(Object.keys(RETAINED).filter((name) => goes.has(name))).toEqual([]);
  });
});
