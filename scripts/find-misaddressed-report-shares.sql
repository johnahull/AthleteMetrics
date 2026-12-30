-- Read-only. Individual report shares whose recipient is not the report's config.athleteId.
-- Athletes merged before 2026-11-15 can have config.athleteId still naming the merged-away account, so their
-- shares no longer give access. Review each row (configured_account_active = false suggests a merged-away account).
-- Usage: psql "$DATABASE_URL" -f scripts/find-misaddressed-report-shares.sql
SELECT s.id AS share_id,
       r.id AS report_id,
       r.organization_id,
       s.athlete_id AS shared_with,
       r.config->>'athleteId' AS configured_athlete_id,
       u.is_active AS configured_account_active,
       s.created_at AS shared_at
FROM report_shares s
JOIN reports r ON r.id = s.report_id
LEFT JOIN users u ON u.id = r.config->>'athleteId'
WHERE r.report_type = 'individual'
  AND r.config->>'athleteId' <> s.athlete_id
ORDER BY r.organization_id, r.id;
