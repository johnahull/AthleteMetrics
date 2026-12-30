# Migration System Remediation Plan

> **Historical document (written 2025-10-30).** The 0014-0021 manual range below describes the
> state at the time. Option 2 was implemented: `scripts/apply-manual-migrations.js` now applies
> every migration file numbered 0014 or above that is not a `*_down.sql` file, in numeric order,
> each in its own transaction (tracked in `manual_migrations`). Down migrations are never applied
> by the script; run them by hand.
>
> **Drizzle runner (`scripts/run-migrations.js`):** all migrations are marked as applied without running only when the
> tables exist and nothing is tracked yet (a database made with `db:push`). Otherwise pending migrations run, and the
> runner stops before changing anything when a migration has no record but is not newer than the newest applied one,
> because drizzle would skip it. The error names the migration and says what to do.
> Tests: `tests/migrations/run-migrations-pending.test.ts`.
>
> **Reserved numbers:** 0144 and 0145 are reserved for AM-FEAT-016, so the manual sequence has a
> gap there until that feature lands (AM-FEAT-015 uses 0146-0149).
> 0153 is provisional for AM-FEAT-019 (eval report templates; 0151 is taken by both the yard-benchmark
> description rewrite and the unmerged AM-FEAT-018 momentum branch): take the next free number at merge.
> 0154 (strip derived metrics from eval templates) and 0155 (eval template audit actions) belong to the same
> AM-FEAT-019 branch and follow 0153 if it is renumbered.
> 0156 (RSI_105 and single-leg CMJ metrics, eval template top-up) is an AM-FEAT-019 follow-up.
> 0157 (full UNIQUE (event_id, user_id) on event_registrations) fixes bulk-add 500s on migration-built databases.
> 0158 (Sayers peak power derived metrics PEAK_POWER_W / PEAK_POWER_REL, AM-FEAT-021) is provisional: renumber at merge if another branch lands 0158 first (file, `_down`, test, tracking row, this line).
> 0159 (athlete-facing explanations for 55 site metrics that had none) is provisional: renumber at merge if another branch lands 0159 first (file, `_down`, test, tracking row, this line).
> 0160 (descriptions, RSI unit and category spellings for site metrics) is provisional: renumber at merge if another branch lands 0160 first (file, `_down`, test, tracking row, this line).
> 0161 (AGILITY_COD_DEFICIT_M_INTERP, metric 5-0-5 minus a 10 m time interpolated from the 10 / 20 yd splits, AM-FEAT-016 revision) is provisional: renumber at merge if another branch lands 0161 first (file, `_down`, test, tracking row, this line).
> 0162 (display_format 'decimal' | 'duration' on site_metrics and custom_org_metrics, mm:ss metrics) is provisional: renumber at merge if another branch lands 0162 first (file, `_down`, test, tracking row, this line).
> 0163 (AGILITY_COD_DEFICIT_M_INTERP sameRunInputs: the 10 / 20 yd splits come from one device-import run) is provisional: renumber at merge if another branch lands 0163 first (file, `_down`, test, tracking row, this line).
> 0164 (women's-soccer 20 / 30 / 40 yd benchmarks re-sourced from Vescovi 2011 or switched off, AM-FEAT-022) is provisional: renumber at merge if another branch lands 0164 first (file, `_down`, tests `migration-0164-*` and `eval-report-yard-sprint-corrected`, tracking row, this line).
> 0165 (removes the 12 seeded JUMP_SJ_HEIGHT benchmarks and their set items; metric, EUR and measurements stay) is provisional: renumber at merge if another branch lands 0165 first (file, `_down`, test, tracking row, this line).
> 0166 (report_templates: saved metrics, benchmark sets and chart choices for the report wizard) is provisional: renumber at merge if another branch lands 0166 first (file, `_down`, test `migration-0166-report-templates`, tracking row, this line).
> 0167 (renames the 16 EUR / RSI tier benchmarks seeded by 0137 to `<Group> - <Tier>` so the group label is EUR, RSI Left, RSI Right or RSI Asymmetry; 0137 must not be replayed after it) is provisional: renumber at merge if another branch lands 0167 first (file, `_down`, test `migration-0167-rename-eur-rsi-tier-groups`, tracking row, this line).
> 0168 (HOP_SL_TRIPLE_L / HOP_SL_TRIPLE_R from meters to feet, converting measurements, benchmarks, goals, report configs; clears peer_percentile_cache) is provisional: renumber at merge if another branch lands 0168 first (file, `_down`, test `0168-triple-hop-meters-to-feet`, tracking row, this line). Back up first; run the derived-metric recalculation afterwards.
> 0169 (HOP_SL_TRIPLE_LSI derived metric, Triple Hop Asymmetry Screening set, soccer triple hop distance tiers in feet; needs 0168 first) is provisional: renumber at merge if another branch lands 0169 first (file, `_down`, test `0169-triple-hop-lsi-and-benchmarks`, tracking row, this line).
> 0170 (seeds 200 AGILITY_5105 tier rows, 10 sets and 200 set items per sex x sport x level) is provisional: renumber at merge if another branch lands 0170 first (file, `_down`, test `migration-0170-seed-5105-tier-benchmarks`, tracking row, this line). 0168 and 0169 are held by the triple-hop branch.

> 0171 (HS boys 40-yard dash tier group and site benchmark set, from OVR Performance data: 5 `lte` tiers, 4.60 to 5.50 s) is provisional: renumber at merge if another branch lands 0171 first (file, `_down`, test `migration-0171-hs-boys-40yd-tiers`, tracking row, this line).

> 0172 (generic sport-less 5-10-5 age-group tiers per sex: 40 `b5105g-*` rows and 2 template sets; deactivates, does not delete, the 200 `b5105-*` rows and 10 `set-5105-*` sets seeded by 0170; auto-enables the same-sex `b5105g-*` rows in `organization_benchmarks` for every org that had a `b5105-<m|f>-*` row enabled, appending display_order after the org's max; the down migration deletes those enablement rows) is provisional: renumber at merge if another branch lands 0172 first (file, `_down`, test `migration-0172-generic-5105-age-group-tiers`, tracking row, this line).

> 0173 (allows the audit actions `user_assigned_to_organization`, `measurements_bulk_delete`, `org_metrics_bulk_updated` and `profile_completed`, which code writes but the `audit_logs` CHECK rejected; the first is written in the same transaction as the site-admin "assign unaffiliated user" membership insert, so without it that route returns 500 and rolls the assignment back, and the others were silently lost) is provisional: renumber at merge if another branch lands 0173 first (file, `_down`, test `0173-missing-audit-actions`, tracking row, this line). Apply to production BEFORE or WITH the release that contains the route. `waiver_submission_received` is still rejected (it also needs resource_type `waiver_submission` and a non-null `user_id`); the test lists it as a known exception.

> 0174 (single-leg triple hop with a bilateral landing: `HOP_SL_TRIPLE_BL_L` / `HOP_SL_TRIPLE_BL_R` copied from the stick-landing legs `HOP_SL_TRIPLE_L` / `_R` with their own explanation text, the derived `HOP_SL_TRIPLE_BL_LSI`, org enablement for every org with `HOP_SL_TRIPLE_L` enabled, and the Triple Hop Bilateral Landing Asymmetry Screening set; no distance tiers, as no norms exist for a two-foot landing; needs 0168 first) is provisional: renumber at merge if another branch lands 0174 first (file, `_down`, test `0174-triple-hop-bilateral-landing`, tracking row, this line). `HOP_SL_TRIPLE_L` / `_R` are created in the admin UI, not by a migration: if either is missing the migration does nothing and is still recorded as applied, so confirm both exist in the target environment first.

> 0175 (10/5 repeat hop inputs: `RSI_105_HEIGHT` (average jump height, in) and `RSI_105_GCT` (average ground contact time, s) as plain entered metrics created from the `RSI_105` row, org enablement for every org with `RSI_105` enabled; `RSI_105` is NOT computed from them, because the device's RSI is the average of per-hop ratios; no benchmarks, not added to the eval report or template; needs 0156 first) is provisional: renumber at merge if another branch lands 0175 first (file, `_down`, test `0175-rsi-105-height-contact-metrics`, tracking row, this line). If `RSI_105` is missing the migration does nothing and is still recorded as applied.

> 0176 (10/5 repeat hop metrics for all sports: clears `sport_associations` to NULL on `RSI_105`, `RSI_105_HEIGHT` and `RSI_105_GCT`, which 0175 had tagged `{Soccer}`; plain `RSI` is untouched; the prior values, NULL included, are kept in `site_metrics_sport_backup_0176` so `_down` restores each row exactly; needs 0175 first) is provisional: renumber at merge if another branch lands 0176 first (file, `_down`, test `0176-rsi-105-all-sports`, tracking row, backup table name, this line). If a code is missing the migration does nothing for it and is still recorded as applied.

> 0181 (HS football position tier groups from McKay et al. 2020: `mckay2020-*` rows in `site_benchmarks` for 40 yd, pro agility, vertical and broad jump, plus template sets; upserts via ON CONFLICT; `_down` removes them). Shipped in v0.38.0 with 0182-0186.
> 0182 (reports.coach_notes jsonb and organizations.ai_style_example text, AI coach notes; AM-FEAT-024 reserves 0179/0180) was renumbered from 0181 when #756 landed 0181 first. Tracking is by file name, so environments that applied the old `0181_add_coach_notes_and_ai_style_example` row run the 0182 file once more; it is idempotent (IF NOT EXISTS). It is provisional: renumber at merge if another branch lands 0182 first (file, `_down`, test `migration-0182-coach-notes`, tracking row, this line).

> 0183 (site_settings.ai_prompt_overrides jsonb, the site-admin editable AI insights prompt wording, and the `site_ai_prompt_changed` audit action: the `audit_logs_action_valid` CHECK is re-defined as the 0173 list plus that value; `_down` drops the column and restores the 0173 list NOT VALID) is provisional: renumber at merge if another branch lands 0183 first (file, `_down`, test `migration-0183-ai-prompt-overrides`, tracking row, this line). Needs 0173 first.

> 0184 (organizations.ai_prompt_overrides jsonb, the org-admin AI insights prompt wording layered on the site wording; `_down` drops the column) is provisional: renumber at merge if another branch lands 0184 first (file, `_down`, test `migration-0184-org-ai-prompt-overrides`, tracking row, this line).

> 0185 (athlete_notes table, AM-FEAT-025 athlete coaching notes: athlete_id and organization_id ON DELETE CASCADE, author_id and event_id ON DELETE SET NULL, index on (athlete_id, organization_id, observed_on); `_down` drops the table) is provisional: renumber at merge if another branch lands 0185 first (open PR #770 holds 0184) (file, `_down`, test `migration-0185-athlete-notes`, tracking row, this line). AM-FEAT-024 (#733-735) also holds provisional numbers. Needs `users`, `organizations` and `events`.

> 0186 (`meaning` text column, nullable, on `site_metrics` and `custom_org_metrics`: the family-facing "what this result means" text edited in `/metrics` and the custom-metric form, read by `getMetricExplanationsAndMeanings`; `_down` drops both columns) is provisional: renumber at merge if another branch lands 0186 first (file, `_down`, test `migration-0186-metric-meaning`, tracking row, this line). AM-FEAT-024 (#733-735) holds provisional 0179/0180.

> 0187 (`wellness_requests.is_standing` boolean NOT NULL DEFAULT false and `wellness_responses.superseded_at` timestamp, nullable, AM-FEAT-027 anytime wellness survey: a standing request stays open until cancelled, and a same-day resubmit marks the earlier row superseded instead of deleting it; `_down` drops both columns) is provisional: renumber at merge if another branch lands 0187 first (file, `_down`, test `migration-0187-wellness-standing-requests`, tracking row, this line).

> 0188 (`email_verification_tokens.identity_proof_at` timestamp, nullable, no default: set when the token's own user redeemed it while signed in; automatic global athlete links share data only with such a proof, so tokens redeemed earlier prove nothing; `_down` drops the column) is provisional: renumber at merge if another branch lands 0188 first (file, `_down`, test `migration-0188-email-verification-identity-proof`, tracking row, this line).

> 0189 (athlete_form_reviews table, AM-FEAT-028 sprint form reviews: athlete_id and organization_id ON DELETE CASCADE, author_id and event_id ON DELETE SET NULL, unique (organization, athlete, video); plus the `push_form_reviews` / `email_form_reviews` notification preference columns; `_down` drops the table and the columns) is provisional: renumber at merge if another branch lands 0189 first (file, `_down`, test `migration-0189-athlete-form-reviews`, tracking row, this line). Needs `users`, `organizations` and `events`.

> 0190 (`reports.result_notes` jsonb, nullable: coach overrides of the automatic result notes on individual reports, AM-FEAT-033 PR 2; `_down` drops the column) is provisional: renumber at merge if another branch lands 0190 first (file, `_down`, test `migration-0190-report-result-notes`, tracking row, this line).

> 0191 (`FLY20_TIME` site metric, 20 yd timed after a 20 yd run-in, plus an `organization_metrics` row for every organization that enables `FLY10_TIME`; `_down` removes them and refuses while any measurement, goal, report benchmark or event metric references the code) is provisional: renumber at merge if another branch lands 0191 first (file, `_down`, test `tests/migrations/0191-fly20-time`, tracking row, this line).

> 0193 (`session_date`, `run_id` and `include_on_reports` on `athlete_form_reviews`, AM-FEAT-035 run media: the training day a form review shows, the device run on that day (`calculationMetadata.runId`, checked by the service, no FK), and the coach's opt-in to the individual report; CHECK `athlete_form_reviews_run_needs_session` and an index on (athlete, organization, session date); `_down` drops them) is provisional: renumber at merge if another branch lands 0193 first (file, `_down`, test `migration-0193-form-review-run-link`, tracking row, this line). Needs 0189.

> 0194 (`has_image` on `athlete_form_reviews`, NOT NULL DEFAULT false, and `video_id` / `video_url` made nullable, AM-FEAT-035 run media: a review is video-only, image-only or both; the kinogram itself lives in the private bucket at `form-reviews/<organization_id>/<id>.jpg`; `_down` restores NOT NULL and drops `has_image`, and refuses while an image-only review exists) is provisional: renumber at merge if another branch lands 0194 first (file, `_down`, test `migration-0194-form-review-image`, tracking row, this line). Needs 0189.

> 0195 (`TOP_SPEED_MPH` fed by the fastest 10 yd fly with a 20 or 30 yd run-in: `dependent_metrics` becomes `{FLY10_TIME, FLY10_TIME_RI30}` and `calculation_config` gets `alternativeSources {"FLY10_TIME":["FLY10_TIME_RI30"]}`; only the row still carrying the production formula `10/fly10_time*2.045` is touched, so a database where it is a plain metric or an admin edited the formula is left alone; the stock 0192 description is replaced; idempotent; `_down` restores `{fly10_time}`, drops `alternativeSources` and the description, and forgets the tracking row; existing days are not recalculated, use the org-admin derived-metric recalculation) is provisional: renumber at merge if another branch lands 0195 first (file, `_down`, test `0195-top-speed-20-30-run-in`, tracking row, this line).

> 0196 (`api_tokens` table for personal API tokens, SHA-256 hash only, CASCADE on user delete; `mcp_enabled`, `mcp_notice_accepted_by`, `mcp_notice_accepted_at` on `organizations`, AM-FEAT-036 MCP server; also re-defines the `audit_logs_action_valid` CHECK as the 0183 list plus `org_mcp_enabled`, `org_mcp_disabled`, `mcp_tool_call`; idempotent; `_down` drops the table and the columns, restores the 0183 list NOT VALID and forgets the tracking row; needs 0183 first) is provisional: renumber at merge if another branch lands 0196 first (file, `_down`, tracking row, this line).

> 0198 (`session_settings`, one row per organization, AM-FEAT-038 session schedule: the Sessions and public page switches, unique public link name, time zone, contact details, messages, waiver link and versions; CASCADE on organization delete; idempotent; `_down` drops the table and forgets the tracking row) is provisional: renumber at merge if another branch lands 0198 first (file, `_down`, test `0198-session-settings`, tracking row, this line). 0197 is reserved for another AM-FEAT-038 PR.

> 0199 (12 session and program tables, AM-FEAT-038 PR 4: `session_locations`, `training_programs`, `program_enrollments`, `session_series`, `session_standing_spots`, `training_sessions`, `session_bookings`, `session_history`, `session_athlete_settings`, `athlete_safety_info`, `waiver_records`, `session_email_outbox`; organization_id and athlete_id ON DELETE CASCADE, actor columns ON DELETE SET NULL; installs the trusted extension `btree_gist` for the exclusion constraint `program_enrollments_no_overlap`, which Drizzle cannot declare, so `scripts/apply-cascade-triggers.sh` also creates it after `db:push`; idempotent; `_down` drops the tables, keeps the extension and forgets the tracking row) is provisional: renumber at merge if another branch lands 0199 first (file, `_down`, test `0199-session-tables`, tracking row, this line). Needs `users` and `organizations`.

> 0200 (`signed_by_guardian`, `voided_at`, `voided_by` on `waiver_records`, AM-FEAT-038 PR 6; idempotent; `_down` drops the columns, so voided waivers would count again, and forgets the tracking row) is provisional: renumber at merge if another branch lands 0200 first (file, `_down`, tests `0199-session-tables` and `0200-waiver-void`, tracking row, this line). Needs 0199.

> 0201 (`session_cancel_tokens`: the SHA-256 hash of every cancel link in a session email, AM-FEAT-038 PR 8; CASCADE on booking and outbox row delete; idempotent; `_down` drops the table, so links already sent stop working, and forgets the tracking row; run it before the 0199 `_down`) is provisional: renumber at merge if another branch lands 0201 first (file, `_down`, tests `0199-session-tables` and `0201-session-cancel-tokens`, tracking row, this line). Needs 0199.
>
> 0202 (`account_linking_tokens.provider_email_verified`: whether Google or Apple vouched for the address, AM-FEAT-038 PR 8; default false; idempotent; `_down` drops the column) is provisional: renumber at merge if another branch lands 0202 first (file, `_down`, test `0202-linking-token-email-verified`, tracking row, this line).
>
> 0203 (`session_locations.map_url`, `address` optional, CHECK `session_locations_address_or_map`: at least one of them, AM-FEAT-038; idempotent; `_down` copies the link into an empty address, then drops the column, so the link of a location with both is lost) is provisional: renumber at merge if another branch lands 0203 first (file, `_down`, tests `0199-session-tables` and `0203-location-map-link`, tracking row, this line). Needs 0199.
>
> 0204 (`evaluation_requests`, booking mode `request`, and `session_settings.message_after_request`, `after_request_url`, `message_after_approval`, `payment_url`, AM-FEAT-038; CASCADE on organization, session and athlete delete; idempotent; `_down` drops the table and the columns and makes request sessions coach-assigned; run it after the 0205 `_down` and before the 0199 `_down`) is provisional: renumber at merge if another branch lands 0204 first (file, `_down`, tests `0198-session-settings`, `0199-session-tables` and `0204-evaluation-requests`, tracking row, this line). Needs 0198 and 0199.
>
> 0205 (`evaluation_requests.hold_until` and `payment`; `contact_email`, `contact_phone` and `injury_answer` can be NULL once a request is booked, AM-FEAT-038; idempotent; `_down` drops the columns, makes approved requests wait for an answer again and deletes booked requests whose contact fields were cleared, not the bookings; run it before the 0204 `_down`) is provisional: renumber at merge if another branch lands 0205 first (file, `_down`, tests `0204-evaluation-requests` and `0205-evaluation-approval`, tracking row, this line). Needs 0204.
>
> 0206 (`evaluation_requests.invited_by`, `invitation` and `known_matches`, status `invited`, and `sport` can be NULL for an invitation, AM-FEAT-038; SET NULL when the coach is deleted; idempotent; `_down` deletes the invitations that are not booked, also accepted ones that wait for a payment or consent, and gives booked ones the sport "Other"; run it before the 0205 `_down`) is provisional: renumber at merge if another branch lands 0206 first (file, `_down`, tests `0204-evaluation-requests`, `0205-evaluation-approval` and `0206-evaluation-invitations`, tracking row, this line). Needs 0205. `drizzle-kit push` does not see a changed CHECK, so a database that was made with an earlier push needs this file. 0206 and 0207 can run in either order.
>
> 0207 (`session_settings.evaluation_hold_hours` and `evaluation_asks_injury`, `evaluation_requests.injury_answer` can be NULL for any request, and `evaluation_refund_checks`, AM-FEAT-038; CASCADE on organization delete; idempotent; `_down` drops the settings and the refund notes, and gives requests without an injury answer "not_sure"; run it before the 0206 and 0205 `_down`) is provisional: renumber at merge if another branch lands 0207 first (file, `_down`, tests `0198-session-settings`, `0204-evaluation-requests`, `0205-evaluation-approval` and `0207-evaluation-policies`, tracking row, this line). Needs 0205.
>
> 0208 (`levels` text[] on `training_sessions` and `training_programs` instead of `age_group`: youth becomes middle and high school, adult stays adult; booking override `wrong_level`, AM-FEAT-038; idempotent; the code before it cannot read these tables, so deploy right after it; `_down` is lossy: only levels of adults alone become adult again, all others youth, and `wrong_level` is removed from the overrides; run it before a code rollback and before the other `_down` files) is provisional: renumber at merge if another branch lands 0208 first (file, `_down`, tests `0199-session-tables` and `0208-session-levels`, tracking row, this line). Needs 0199. `drizzle-kit push` does not see the changed override CHECKs, so a database that was made with an earlier push needs this file.
>
> 0209 (`training_sessions.repeat_id` and `repeat_slot`: the dates of a repeating session are linked, AM-FEAT-038; 3 CHECKs, 1 index; idempotent; `_down` drops the columns, so every session stays but is no longer linked; run it before the 0199 `_down`) is provisional: renumber at merge if another branch lands 0209 first (file, `_down`, tests `0199-session-tables` and `0209-session-repeats`, tracking row, this line). Needs 0199.
>
> 0211 (index `training_sessions_org_date_idx` on `(organization_id, session_date)` for the coach week and month views, AM-FEAT-038; idempotent; `_down` drops the index only) is provisional: #978 holds 0210. Renumber at merge if another branch lands 0211 first (file, `_down`, tests `0199-session-tables` and `0211-session-date-index`, tracking row, this line). Needs 0199.
>
> **`migrations/0000-0013` (checked 2026-12-29):** neither runner applies them (`db:migrate` reads `drizzle/migrations/`,
> `db:migrate:manual` starts at 0014). Compared with a database built by `db:push` plus every manual migration, 0213 adds
> the indexes that nothing else served (audit_logs x4, measurements submitted_by / verified_by / team_id,
> user_organizations (organization_id, user_id), user_teams both orders); idempotent; `_down` drops them.
> Left out because an existing index serves the same lookup: `teams_org_name_unique`, `organizations_is_active_idx`, the
> partial `users(id)` / `deleted_at` indexes, `idx_measurements_date_metric`, `idx_measurements_user_date`,
> `idx_user_organizations_user_org`. Left out on purpose: CHECKs `check_is_active_deleted_at_consistency` (0002) and
> `audit_logs_details_length` (0003). Production does not have them by this path, and adding them could fail the deploy on
> existing rows or start refusing writes.
>
> 0214 (`session_bookings.reply`, `reply_starts_at` and `replied_at`: the family's Yes or No for one start time, AM-FEAT-038; 2 CHECKs; no backfill; idempotent; code from before it ignores the columns; `_down` drops them, so every booking stays and the answers are lost; run it before the 0199 `_down`) is provisional: #1028 holds 0212 and #1051 holds 0213. Renumber at merge if another branch lands 0214 first (file, `_down`, tests `0199-session-tables` and `0214-booking-reply`, tracking row, this line). Needs 0199.

## Current State (2025-10-30)

### Overview
The AthleteMetrics project has a **hybrid migration system** that is causing issues with applying new migrations in CI/CD:

- **Drizzle-generated migrations**: 1 migration (0000) with snapshot file
- **Manual SQL migrations**: 21 migrations (0001-0021) without snapshot files
- **Applied to staging/production**: Migrations 0000-0013
- **Pending migrations**: 0014-0021 (cannot be applied via drizzle)

### Architecture Issue

Drizzle's `migrate()` function requires **both** files for each migration:
1. **SQL file**: `migrations/0014_add_organization_soft_delete_indexes.sql` ✅ EXISTS
2. **Snapshot file**: `migrations/meta/0014_snapshot.json` ❌ MISSING

Without snapshots, Drizzle silently skips migrations during `npm run db:migrate`.

### Impact

- ✅ CI passes after fix (minMigrationCount set to 13)
- ⚠️ Migrations 0014-0021 are defined but not applied
- ⚠️ Future schema changes in those migrations won't reach staging/production
- ⚠️ Schema drift between environments is possible

## Affected Migrations

Migrations that cannot be applied via drizzle (missing snapshots):

| Migration | Description | Risk Level |
|-----------|-------------|------------|
| 0014 | Add organization soft delete indexes | Low - Performance optimization |
| 0015 | Add measurements.organization_id column | **HIGH** - Data model change |
| 0016 | Add measurements table indexes | Medium - Performance optimization |
| 0017 | Add composite analytics indexes | Medium - Performance optimization |
| 0018 | Add org query composite indexes | Medium - Performance optimization |
| 0019 | Add user_teams temporal index | Low - Performance optimization |
| 0020 | Add measurements org/metric analytics index | Medium - Performance optimization |
| 0021 | Backfill measurements.organization_id | **HIGH** - Data migration |

**CRITICAL**: Migrations 0015 and 0021 are essential for multi-tenancy:
- 0015 adds the `organization_id` column to measurements
- 0021 backfills existing data with organization_id values

## Remediation Options

### Option 1: Generate Snapshot Files (Recommended)

**Approach**: Generate snapshot JSON files for migrations 0014-0021 to make them drizzle-compatible.

**Pros**:
- Maintains consistency with drizzle migration system
- Allows using `npm run db:migrate` for all migrations
- Snapshots provide rollback capability

**Cons**:
- Complex for already-applied migrations (0014-0021 SQL exists)
- Requires careful manual snapshot creation

**Implementation Steps**:
1. For each migration 0014-0021, create a snapshot JSON file in `migrations/meta/`
2. Snapshots should match the schema state after the migration SQL runs
3. Test snapshots by applying to a fresh database
4. Update CI to verify all migrations have snapshots

**Effort**: Medium (4-8 hours)

### Option 2: Separate Manual Migration System

**Approach**: Keep migrations 0014-0021 as pure SQL and apply them outside of drizzle.

**Pros**:
- Simpler - no need to reverse-engineer snapshots
- More explicit control over SQL execution
- Easier to understand for developers

**Cons**:
- Two migration systems to maintain
- More complex CI/CD workflow

**Implementation Steps**:
1. Create `scripts/apply-manual-migrations.js` to run migrations 0014-0021
2. Update CI workflow to run manual migrations after drizzle migrations
3. Add tracking mechanism for manual migrations
4. Update documentation

**Effort**: Low (2-4 hours)

### Option 3: Regenerate Migration History

**Approach**: Start fresh with a new drizzle migration history.

**Pros**:
- Clean slate - all migrations properly generated by drizzle
- Consistent migration system going forward

**Cons**:
- **HIGH RISK** - requires careful production migration
- Existing databases need special handling
- Significant testing required

**Implementation Steps**:
1. Export production schema to SQL
2. Create new migration 0000 with drizzle-kit generate
3. Create migration plan for production databases
4. Extensive testing in staging before production

**Effort**: High (8-16 hours)

## Recommended Approach: Option 2 (Separate Manual Migration System)

Given the current state and risk profile, **Option 2** is recommended because:

1. **Low Risk**: Doesn't touch existing migration system
2. **Quick Fix**: Can be implemented and tested rapidly
3. **Explicit**: Makes the dual-system nature clear to developers
4. **Pragmatic**: Acknowledges the current architecture rather than fighting it

## Implementation Plan (Option 2)

### Phase 1: Create Manual Migration Script (30 min)

```javascript
// scripts/apply-manual-migrations.js
#!/usr/bin/env node

/**
 * Apply manual SQL migrations that don't have drizzle snapshots
 * These migrations are tracked separately from drizzle's system
 */

import postgres from 'postgres';
import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Migrations to apply (in order)
const MANUAL_MIGRATIONS = [
  '0014_add_organization_soft_delete_indexes',
  '0015_add_measurements_organization_columns',
  '0016_add_measurements_table_indexes',
  '0017_add_composite_analytics_indexes',
  '0018_add_org_query_composite_indexes',
  '0019_add_user_teams_temporal_index',
  '0020_add_measurements_org_metric_analytics_index',
  '0021_backfill_measurements_org_from_users',
];

async function applyManualMigrations() {
  const DATABASE_URL = process.env.DATABASE_URL;

  if (!DATABASE_URL) {
    console.error('❌ DATABASE_URL required');
    process.exit(1);
  }

  const sql = postgres(DATABASE_URL, {
    max: 1,
    ssl: DATABASE_URL.includes('localhost') ? false : 'require'
  });

  try {
    console.log('🔄 Applying manual SQL migrations...\n');

    // Create tracking table for manual migrations
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS manual_migrations (
        id SERIAL PRIMARY KEY,
        migration_name TEXT NOT NULL UNIQUE,
        applied_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Check which migrations are already applied
    const applied = await sql.unsafe(`
      SELECT migration_name FROM manual_migrations
    `);
    const appliedNames = new Set(applied.map(r => r.migration_name));

    // Apply each migration
    for (const migrationName of MANUAL_MIGRATIONS) {
      if (appliedNames.has(migrationName)) {
        console.log(`⏭️  ${migrationName} (already applied)`);
        continue;
      }

      console.log(`🔄 Applying ${migrationName}...`);

      const sqlFile = join(__dirname, '..', 'migrations', `${migrationName}.sql`);
      const migrationSQL = readFileSync(sqlFile, 'utf8');

      await sql.begin(async sql => {
        await sql.unsafe(migrationSQL);
        await sql.unsafe(`
          INSERT INTO manual_migrations (migration_name)
          VALUES ($1)
        `, [migrationName]);
      });

      console.log(`✅ ${migrationName} applied\n`);
    }

    console.log('✅ All manual migrations applied successfully\n');
    process.exit(0);
  } catch (error) {
    console.error('\n❌ Manual migration failed\n');
    console.error(`Error: ${error.message}`);
    console.error(`\nStack: ${error.stack}`);
    process.exit(1);
  } finally {
    await sql.end();
  }
}

applyManualMigrations();
```

### Phase 2: Update CI Workflow (15 min)

Add manual migration step after drizzle migrations:

```yaml
- name: Run database migrations
  run: |
    echo "🔄 Running drizzle migrations..."
    npm run db:migrate
    echo "🔄 Running manual SQL migrations..."
    node scripts/apply-manual-migrations.js
  env:
    DATABASE_URL: ${{ secrets.RAILWAY_STAGING_PUBLIC_DATABASE_URL }}
```

### Phase 3: Update package.json (5 min)

```json
{
  "scripts": {
    "db:migrate": "node scripts/run-migrations.js",
    "db:migrate:manual": "node scripts/apply-manual-migrations.js",
    "db:migrate:all": "npm run db:migrate && npm run db:migrate:manual"
  }
}
```

### Phase 4: Test in Staging (30 min)

1. Run manual migration script against staging database
2. Verify all 8 migrations applied successfully
3. Check that measurements.organization_id column exists
4. Verify indexes were created

### Phase 5: Update Documentation (15 min)

Update CLAUDE.md and README with new migration workflow:

```markdown
## Database Migrations

This project uses a **dual migration system**:

1. **Drizzle migrations** (`drizzle/migrations/`): Applied via `npm run db:migrate`
2. **Manual SQL migrations** (`migrations/`, 0014 and above): Applied via `npm run db:migrate:manual`

To apply all migrations: `npm run db:migrate:all`

### Why Two Systems?

Migrations 0014-0021 were created without drizzle snapshot files, so they
cannot be applied by drizzle's migrate() function. Rather than regenerate
the entire migration history (high risk), we maintain them as manual SQL.
```

## Testing Checklist

Before merging:

- [ ] Manual migration script created and tested locally
- [ ] CI workflow updated with manual migration step
- [ ] Staging database successfully migrated
- [ ] Measurements table has organization_id column
- [ ] All 8 indexes created successfully
- [ ] No schema drift between staging and expected state
- [ ] Documentation updated

## Rollback Plan

If manual migrations fail:

1. **Immediate**: Revert CI workflow changes
2. **Data safety**: Manual migrations use transactions - failed migrations auto-rollback
3. **Recovery**: Restore database from backup (taken before migrations)
4. **Fix**: Debug migration SQL, fix, and re-run

## Future Considerations

Once manual migrations are stable, consider:

1. **Consolidation**: Merge manual migrations into drizzle by generating snapshots
2. **New migrations**: All future migrations should be drizzle-generated
3. **Tooling**: Create utility to verify snapshot/SQL file pairs exist

## Questions?

Contact: @johnahull or check `docs/database-migration-rollback.md`
