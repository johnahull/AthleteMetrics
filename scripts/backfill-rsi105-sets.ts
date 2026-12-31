/**
 * Link older 10/5 repeat hop results: give RSI_105, RSI_105_HEIGHT and RSI_105_GCT rows of one attempt a shared
 * calculationMetadata.runId, as the hop set entry does.
 *
 * A group is one athlete, date, organization and event. It is linked only when it has exactly one RSI, at most one
 * height, at most one contact time, at least one of those two, all entered by one person, and no row linked before.
 * With all three, the RSI must also be within 15% of what height and contact time give (as height / contact time or
 * flight time / contact time, devices differ): otherwise they are likely the best values of different attempts.
 * A pair cannot be checked this way, so read its values in the dry run.
 * Every other group that has a height or contact time is listed with the reason.
 *
 * Usage:
 *   1. DATABASE_URL="..." npx tsx scripts/backfill-rsi105-sets.ts            # dry run (default)
 *   2. Review both lists.
 *   3. DATABASE_URL="..." npx tsx scripts/backfill-rsi105-sets.ts --apply    # save the output: it records what changed
 * Running it again is safe. Output has ids, dates and values, no names.
 */

import { pathToFileURL } from 'url';
import { sql } from 'drizzle-orm';
import { db } from '../packages/api/db';

export interface HopGroup {
  userId: string;
  date: string;
  organizationId: string | null;
  ids: string[];
  /** "metric value" per row, in the order of ids */
  values: string[];
  /** Why it is left alone; null when it is linked */
  reason: string | null;
}

const grouped = sql`
  SELECT "userId", date, "organizationId", ids, "values",
    CASE
      WHEN reason IS NOT NULL THEN reason
      WHEN rsi > 0 AND inches > 0 AND contact > 0
        AND abs(inches * 0.0254 / contact / rsi - 1) > 0.15
        AND abs(sqrt(8 * inches * 0.0254 / 9.81) / contact / rsi - 1) > 0.15
      THEN 'values do not agree'
    END AS reason
  FROM (
    SELECT user_id AS "userId", date::text AS date, organization_id AS "organizationId",
      array_agg(id::text ORDER BY metric, id) AS ids,
      array_agg(metric || ' ' || value ORDER BY metric, id) AS "values",
      max(value) FILTER (WHERE metric = 'RSI_105') AS rsi,
      max(value) FILTER (WHERE metric = 'RSI_105_HEIGHT') AS inches,
      max(value) FILTER (WHERE metric = 'RSI_105_GCT') AS contact,
      CASE
        WHEN count(calculation_metadata->>'runId') > 0 THEN 'some rows are already linked'
        WHEN count(*) FILTER (WHERE metric = 'RSI_105') = 0 THEN 'no RSI'
        WHEN count(*) FILTER (WHERE metric = 'RSI_105') > 1 THEN 'several RSI results'
        WHEN count(*) FILTER (WHERE metric = 'RSI_105_HEIGHT') > 1 THEN 'several heights'
        WHEN count(*) FILTER (WHERE metric = 'RSI_105_GCT') > 1 THEN 'several contact times'
        WHEN count(DISTINCT submitted_by) > 1 THEN 'entered by different people'
      END AS reason
    FROM measurements
    WHERE metric IN ('RSI_105', 'RSI_105_HEIGHT', 'RSI_105_GCT')
    GROUP BY user_id, date, organization_id, event_id
    HAVING count(*) FILTER (WHERE metric <> 'RSI_105') > 0
      AND count(calculation_metadata->>'runId') < count(*)
  ) g`;

export async function findHopGroups(): Promise<HopGroup[]> {
  return [...await db.execute(sql`${grouped} ORDER BY 1, 2`) as unknown as HopGroup[]];
}

/** Link the clear groups, worked out again in the same statement. Returns the changed rows. */
export async function linkHopSets(): Promise<Array<{ id: string; runId: string }>> {
  return [...await db.execute(sql`
    WITH sets AS MATERIALIZED (
      SELECT g.ids, gen_random_uuid()::text AS run_id FROM (${grouped}) g WHERE g.reason IS NULL
    )
    UPDATE measurements m SET calculation_metadata =
      jsonb_build_object('formula', 'linked_backfill', 'sourceValues', '{}'::jsonb, 'calculatedAt', now())
      || coalesce(m.calculation_metadata, '{}'::jsonb)
      || jsonb_build_object('runId', s.run_id)
    FROM sets s
    WHERE m.id::text = ANY(s.ids) AND m.calculation_metadata->>'runId' IS NULL
    RETURNING m.id, m.calculation_metadata->>'runId' AS "runId"`) as unknown as Array<{ id: string; runId: string }>];
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { host, pathname } = new URL(process.env.DATABASE_URL!);
  console.log(`Database: ${host}${pathname}`);

  const groups = await findHopGroups();
  const clear = groups.filter((g) => !g.reason);
  const left = groups.filter((g) => g.reason);
  const line = (g: HopGroup) => `    athlete ${g.userId}, ${g.date}: ${g.ids.map((id, i) => `${id} (${g.values[i]})`).join(', ')}`;

  console.log(`  sets to link: ${clear.length}`);
  for (const g of clear) console.log(line(g));
  console.log(`  left alone: ${left.length}`);
  for (const g of left) console.log(`${line(g)} (${g.reason})`);

  if (!apply) {
    console.log('Dry run: nothing changed. Re-run with --apply to link the sets.');
    return;
  }
  const linked = await linkHopSets();
  for (const r of linked) console.log(`[backfill-rsi105-sets] linked: ${r.id}, set ${r.runId}`);
  console.log(`Linked rows: ${linked.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
