/**
 * Give verified measurements without an organization the one their athlete belonged to on the measurement date
 * (organization_id is null). Organization-scoped analytics would otherwise leave these rows out.
 *
 * Only staff-entered, verified rows are considered. Self-submitted rows are personal and stay without one.
 * A row is assigned only when the athlete belonged to exactly one organization on that date, by membership or by team,
 * and nothing points to another one:
 *   - no tie to another organization between that date and the day the row was written (older results are often
 *     imported later, by the organization the athlete joined in between);
 *   - the team or event on the row, when there is one, is of that organization;
 *   - whoever entered it is now coach or org admin of that organization, or a site admin.
 * Every other row is listed with the reason, for a decision by hand.
 *
 * Known limit: removing someone from an organization deletes the membership row, so a membership that ended leaves no
 * trace here unless the athlete was also on a team.
 *
 * Usage, after the code change is deployed:
 *   1. DATABASE_URL="..." npx tsx scripts/backfill-measurement-organization.ts            # dry run (default)
 *   2. Review both lists.
 *   3. DATABASE_URL="..." npx tsx scripts/backfill-measurement-organization.ts --apply    # save the output: it is
 *      the only record of which rows were changed
 * Running it again is safe. Output has ids and dates, no names.
 */

import { pathToFileURL } from 'url';
import { sql } from 'drizzle-orm';
import { db } from '../packages/api/db';

export interface MeasurementWithoutOrganization {
  id: string;
  userId: string;
  date: string;
  /** The organization to assign; null when the row is left alone */
  organizationId: string | null;
  /** Why it is left alone; null when it is assigned */
  reason: string | null;
}

/**
 * "+ 2": joined_at is a moment and the measurement date a calendar day in an unknown time zone, so a tie counts from the
 * day before it was recorded, as in MeasurementService (joinedByMeasurementDay).
 */
const resolved = sql`
  WITH ties AS (
    SELECT user_id, organization_id, created_at AS joined_at, created_at AS first_joined_at, NULL::timestamp AS left_at,
      false AS end_unknown
    FROM user_organizations
    UNION ALL
    -- rejoining a team moves joined_at, created_at keeps the first time
    SELECT ut.user_id, t.organization_id, ut.joined_at, LEAST(ut.joined_at, ut.created_at), ut.left_at, NOT ut.is_active AND ut.left_at IS NULL
    FROM user_teams ut JOIN teams t ON t.id = ut.team_id
  ), candidates AS (
    SELECT m.id, m.user_id, m.date, m.submitted_by, m.event_id, NULLIF(trim(m.team_id), '') AS team_id,
      ARRAY(
        SELECT DISTINCT x.organization_id FROM ties x
        WHERE x.user_id = m.user_id AND NOT x.end_unknown
          AND x.joined_at < m.date + 2 AND (x.left_at IS NULL OR x.left_at >= m.date)
      ) AS on_date,
      ARRAY(
        SELECT DISTINCT x.organization_id FROM ties x
        WHERE x.user_id = m.user_id
          AND x.first_joined_at < GREATEST(m.date, m.created_at::date) + 2 AND (x.left_at IS NULL OR x.left_at >= m.date)
        ORDER BY 1
      ) AS possible
    FROM measurements m
    WHERE m.organization_id IS NULL AND m.is_verified AND m.user_id <> m.submitted_by
  ), checked AS (
    SELECT c.*, CASE
      WHEN cardinality(c.on_date) = 0 THEN 'no organization on that date'
      WHEN cardinality(c.possible) > 1 THEN 'several organizations: ' || array_to_string(c.possible, ', ')
      WHEN c.team_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM teams t WHERE t.id = c.team_id AND t.organization_id = c.on_date[1]
      ) THEN 'its team is deleted or of another organization'
      WHEN c.event_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM events e WHERE e.id = c.event_id AND e.organization_id = c.on_date[1]
      ) THEN 'its event is deleted or not of that organization'
      WHEN NOT EXISTS (
          SELECT 1 FROM user_organizations s WHERE s.user_id = c.submitted_by AND s.organization_id = c.on_date[1]
            AND s.role IN ('coach', 'org_admin')
        )
        AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = c.submitted_by AND u.is_site_admin)
      THEN 'entered by someone who is not staff of that organization'
    END AS reason
    FROM candidates c
  )
  SELECT id, user_id, date::text AS date, reason,
    CASE WHEN reason IS NULL THEN on_date[1] END AS organization_id
  FROM checked`;

/** Every verified, staff-entered measurement without an organization, with the one to assign or why there is none. */
export async function findMeasurementsWithoutOrganization(): Promise<MeasurementWithoutOrganization[]> {
  return [...await db.execute(sql`
    SELECT id, user_id AS "userId", date, organization_id AS "organizationId", reason
    FROM (${resolved}) r ORDER BY user_id, date, id`) as unknown as MeasurementWithoutOrganization[]];
}

/** Assign them, worked out again in the same statement. Returns the changed rows. */
export async function assignOrganizations(): Promise<Array<{ id: string; organizationId: string }>> {
  return [...await db.execute(sql`
    UPDATE measurements m SET organization_id = r.organization_id
    FROM (${resolved}) r
    WHERE m.id = r.id AND m.organization_id IS NULL AND r.organization_id IS NOT NULL
    RETURNING m.id, m.organization_id AS "organizationId"`) as unknown as Array<{ id: string; organizationId: string }>];
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { host, pathname } = new URL(process.env.DATABASE_URL!);
  console.log(`Database: ${host}${pathname}`);

  const [totals] = await db.execute(sql`
    SELECT count(*)::int AS "all", count(*) FILTER (WHERE user_id = submitted_by)::int AS "own",
      count(*) FILTER (WHERE user_id <> submitted_by AND NOT is_verified)::int AS "unverified"
    FROM measurements WHERE organization_id IS NULL`) as unknown as Array<{ all: number; own: number; unverified: number }>;
  const rows = await findMeasurementsWithoutOrganization();
  const toAssign = rows.filter((r) => r.organizationId);
  const left = rows.filter((r) => !r.organizationId);

  console.log(`Measurements without an organization: ${totals.all}`);
  console.log(`  self-submitted, stay personal: ${totals.own}`);
  console.log(`  entered by someone else but not verified, not considered: ${totals.unverified}`);
  console.log(`  to assign: ${toAssign.length}`);
  for (const r of toAssign) console.log(`    ${r.id}, athlete ${r.userId}, ${r.date}: organization ${r.organizationId}`);
  console.log(`  left alone, decide by hand: ${left.length}`);
  for (const r of left) console.log(`    ${r.id}, athlete ${r.userId}, ${r.date}: ${r.reason}`);

  if (!apply) {
    console.log('Dry run: nothing changed. Re-run with --apply to assign the organizations.');
    return;
  }
  const assigned = await assignOrganizations();
  for (const r of assigned) console.log(`[backfill-measurement-organization] assigned: ${r.id}, organization ${r.organizationId}`);
  console.log(`Assigned: ${assigned.length} of ${toAssign.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
