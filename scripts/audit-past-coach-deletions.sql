-- Read only: how many coaches were deleted in the past, and how many @temp.local accounts exist. Counts only.
-- Usage: psql "$DATABASE_URL" -f scripts/audit-past-coach-deletions.sql
--
-- The app wrote no audit row when a user or athlete was deleted (as of v0.51; audit action 'user_deleted' came only from
-- scripts/merge-duplicate-users.ts, since removed), so 1a cannot rule out a deletion through the app. The other queries look for the
-- traces a deletion leaves: it sets audit_logs.user_id, invitations.accepted_by and measurements.verified_by to NULL.
-- DELETE /api/athletes/:id removes the users row (and, before the fix, every measurement that coach had entered).
-- DELETE /api/users/:id only marks the user deleted. Deleted measurements cannot be counted here, only in a backup.

BEGIN TRANSACTION READ ONLY;

\echo '1a. Audit rows with action user_deleted (merges of duplicate accounts are not real deletions)'
SELECT count(*) FILTER (WHERE details LIKE '%"operation":"user_merged"%') AS merges,
       count(*) FILTER (WHERE details IS NULL OR details NOT LIKE '%"operation":"user_merged"%') AS other
FROM audit_logs WHERE action = 'user_deleted';

\echo '1b. Audit rows, not people: accepted staff invitations whose account was deleted since, either way (compare with 1c)'
SELECT CASE WHEN details LIKE '%"role":"coach"%' THEN 'coach' ELSE 'org_admin' END AS role,
       count(*) AS audit_rows, min(created_at)::date AS first_accepted, max(created_at)::date AS last_accepted
FROM audit_logs
WHERE action = 'invitation_accepted' AND user_id IS NULL
  AND (details LIKE '%"role":"coach"%' OR details LIKE '%"role":"org_admin"%')
GROUP BY 1 ORDER BY 1;

\echo '1c. Staff marked deleted whose users row still exists (their measurements were kept)'
SELECT m.role, count(DISTINCT u.id) AS accounts, min(u.deleted_at)::date AS first_deleted, max(u.deleted_at)::date AS last_deleted
FROM users u JOIN user_organizations m ON m.user_id = u.id
WHERE u.deleted_at IS NOT NULL AND m.role IN ('coach', 'org_admin')
GROUP BY 1 ORDER BY 1;

\echo '1d. People given a staff role by an admin whose users row is gone (any measurements they had entered went with it)'
SELECT a.action, count(DISTINCT a.resource_id) AS accounts_gone
FROM audit_logs a
WHERE a.action IN ('user_role_updated', 'user_assigned_to_organization')
  AND a.details ~ '"(newRole|role)":"(coach|org_admin)"'
  AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = a.resource_id)
GROUP BY 1 ORDER BY 1;

\echo '1e. Verified, hand-entered measurements without a verifier (a verifier was probably deleted; other causes are possible)'
SELECT count(*) AS measurements, count(DISTINCT organization_id) AS organizations
FROM measurements
WHERE is_verified AND verified_by IS NULL AND NOT is_calculated AND import_source IS NULL;

\echo '2a. Accounts with a @temp.local address (invented by the system, not deliverable)'
SELECT count(*) AS accounts,
       count(*) FILTER (WHERE u.deleted_at IS NULL AND u.is_active) AS active,
       count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM unnest(u.emails) e WHERE lower(e) NOT LIKE '%@temp.local')) AS no_other_address,
       count(*) FILTER (WHERE u.is_email_verified) AS marked_verified
FROM users u
WHERE EXISTS (SELECT 1 FROM unnest(u.emails) e WHERE lower(e) LIKE '%@temp.local');

\echo '2b. The same accounts, not deleted, by role in an organization (one account can count in several rows)'
SELECT coalesce(m.role, 'no organization') AS role, count(DISTINCT u.id) AS accounts
FROM users u LEFT JOIN user_organizations m ON m.user_id = u.id
WHERE u.deleted_at IS NULL AND EXISTS (SELECT 1 FROM unnest(u.emails) e WHERE lower(e) LIKE '%@temp.local')
GROUP BY 1 ORDER BY 1;

ROLLBACK;
