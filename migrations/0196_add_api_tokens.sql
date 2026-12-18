-- Migration 0196: personal API tokens + organization MCP switch (AM-FEAT-036, PR 1)
--
-- api_tokens: bearer tokens a coach / org admin creates for an AI agent. Only the SHA-256 hash is stored (token_hash);
-- token_prefix is the 8 characters after "am_pat_" for display. CASCADE on user delete. organizations gains the MCP switch
-- (off by default) and who accepted the notice, and when (no FK on mcp_notice_accepted_by: historical reference).
-- Must match packages/shared/schema/tables/api-tokens.ts and core.ts (CI builds its DB with db:push).
--
-- The number is provisional: renumber at merge if another branch lands 0196 first (file, `_down`, tracking row, the
-- line in docs/MIGRATION_SYSTEM_REMEDIATION.md).
--
-- IDEMPOTENT: safe to run multiple times.

CREATE TABLE IF NOT EXISTS api_tokens (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  token_hash VARCHAR(64) NOT NULL,
  token_prefix VARCHAR(8) NOT NULL,
  scope TEXT NOT NULL DEFAULT 'read',
  last_used_at TIMESTAMP,
  expires_at TIMESTAMP NOT NULL,
  revoked_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT api_tokens_token_hash_unique UNIQUE (token_hash)
);

CREATE INDEX IF NOT EXISTS api_tokens_user_idx ON api_tokens (user_id);

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS mcp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS mcp_notice_accepted_by VARCHAR(36);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS mcp_notice_accepted_at TIMESTAMP;

-- The audit CHECK: the 0183 list plus the three MCP actions (a strict superset)
ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_action_valid;

ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_action_valid CHECK (action IN (
    -- Organization actions
    'organization_created',
    'organization_updated',
    'organization_deactivated',
    'organization_reactivated',
    'organization_deleted',
    'organization_dependencies_viewed',
    'organization_type_accessed',
    'site_admin_access',
    'site_admin_organization_access',

    -- User actions
    'user_created',
    'user_updated',
    'user_deleted',
    'user_role_changed',
    'user_role_updated',
    'user_registered',
    'role_changed',
    'password_reset_unknown_email',
    'email_verification_requested',
    'password_change_failed',
    'privilege_restoration_blocked',
    'admin_password_synced',
    'privilege_restored',
    'oauth_login',

    -- Legal acceptance action
    'legal_accepted',

    -- Team actions
    'team_created',
    'team_updated',
    'team_deleted',
    'team_archived',

    -- Measurement actions
    'measurement_created',
    'measurement_updated',
    'measurement_deleted',
    'measurements_bulk_verify',
    'measurements_bulk_unverify',

    -- Invitation actions
    'invitation_created',
    'invitation_accepted',
    'invitation_cancelled',
    'invitation_resent',

    -- Session actions
    'sessions_revoked',
    'zombie_sessions_cleaned',
    'zombie_cleanup_failed',
    'session_revocation_failed',

    -- Metric actions
    'metric_created',
    'metric_updated',
    'metric_enabled',
    'metric_disabled',
    'metric_deleted',
    'org_metric_enabled',
    'org_metric_disabled',
    'org_metric_updated',
    'org_metrics_bulk_enabled',

    -- Benchmark actions
    'benchmark_created',
    'benchmark_updated',
    'benchmark_deleted',
    'benchmark_enabled',
    'benchmark_disabled',
    'custom_benchmark_created',
    'custom_benchmark_updated',
    'custom_benchmark_deleted',
    'org_benchmark_enabled',
    'org_benchmark_disabled',
    'org_benchmark_updated',

    -- AI feature actions
    'org_ai_enabled_by_site_admin',
    'org_ai_disabled_by_site_admin',
    'org_ai_enabled_by_org_admin',
    'org_ai_disabled_by_org_admin',
    'site_ai_model_changed',
    'report_ai_insights_generated',
    'report_ai_insights_updated',
    'report_ai_insights_generation_failed',

    -- Organization type actions
    'organization_type_metrics_queried',
    'organization_type_benchmarks_queried',

    -- Cache actions
    'cache_invalidated',
    'cache_invalidation_failed',

    -- Site settings actions
    'site_wellness_module_toggled',
    'site_sprint_fv_module_toggled',

    -- Organization wellness actions
    'org_wellness_enabled',
    'org_wellness_disabled',

    -- Organization events actions
    'org_events_enabled',
    'org_events_disabled',

    -- Membership request actions
    'membership_request_created',
    'membership_request_approved',
    'membership_request_rejected',
    'membership_request_cancelled',
    'organization_join_code_regenerated',
    'organization_join_code_set',
    'organization_membership_settings_updated',

    -- Event actions
    'event_created',
    'event_updated',
    'event_deleted',
    'event_frozen',
    'event_unfrozen',
    'event_freeze_overridden',
    'event_results_published',
    'event_registration_created',
    'event_registration_approved',
    'event_registration_declined',
    'event_registration_cancelled',
    'event_registration_checked_in',
    'event_registration_promoted',
    'event_invitation_created',
    'event_invitation_accepted',
    'event_invitation_declined',
    'event_invitation_cancelled',

    -- Event metric actions
    'event_metric_added',
    'event_metric_removed',
    'event_metric_updated',
    'event_metrics_reordered',
    'event_metrics_bulk_added',

    -- Event results actions
    'event_results_unpublished',
    'event_results_visibility_changed',

    -- Training module actions
    'site_training_module_toggled',
    'org_training_enabled',

    -- Parent/COPPA actions
    'parent_unlinked_child',

    -- Profile management actions
    -- Note: `profile_merge` is emitted by services/profile-merge-service.ts:634
    -- but was never added to a forward-only constraint migration. Added here
    -- so existing prod audit rows satisfy the constraint.
    'profile_merge',

    -- Eval battery template actions (AM-FEAT-019)
    'eval_template_updated',
    'eval_template_deleted',

    -- Written by code but never added to a constraint migration (migration 0173)
    'user_assigned_to_organization',   -- routes/organization-routes.ts (site admin assigns a user with no org)
    'measurements_bulk_delete',        -- routes/measurement-routes.ts
    'org_metrics_bulk_updated',        -- services/metric-service.ts
    'profile_completed',               -- routes/profile-routes.ts

    -- Site-admin edit of the AI insights prompt wording (migration 0183)
    'site_ai_prompt_changed',          -- routes/site-settings-routes.ts

    -- MCP server (migration 0196)
    'org_mcp_enabled',                 -- routes/organization-routes.ts
    'org_mcp_disabled',                -- routes/organization-routes.ts
    'mcp_tool_call',                   -- mcp/tools.ts
    'api_token_created',               -- routes/api-token-routes.ts
    'api_token_revoked'                -- routes/api-token-routes.ts
));

COMMENT ON CONSTRAINT audit_logs_action_valid ON audit_logs IS
  'Valid audit log actions: list of 0183 plus org_mcp_enabled, org_mcp_disabled, mcp_tool_call, api_token_created, api_token_revoked (migration 0196).';
