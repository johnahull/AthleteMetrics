/**
 * Count the rows that name a user (or global athlete) who no longer exists and, with --apply, delete those that are data
 * about that person. A soft-deleted user, and one whose data was removed on a parent's request (COPPA), still has a
 * users row, so their rows are not orphans and are never touched.
 *
 * Every column that names a person is found in the Drizzle schema. What happens to its orphans:
 *   - ON DELETE CASCADE or no action: deleted. The database refuses such orphans, so a count above 0 means that this
 *     database lacks the foreign key; find out why before applying.
 *   - ON DELETE SET NULL: kept. The column says who did something, or the row outlives the person on purpose.
 *   - no foreign key: the rule in NO_FOREIGN_KEY. A column without one stops the script.
 *   - RETAINED: kept, whatever the foreign key says (waivers, consents).
 * Reports name their athlete in config.athleteId: eval reports are deleted; an individual report stays and loses its
 * notes, AI insights and public copies (as coppa-deletion-service.ts does, steps 4b-2 and 4c).
 * An id that is not a UUID is a placeholder (a public wellness form stores 'magic-link-submission'): counted, never deleted.
 *
 * Not covered: lists of athlete ids (wellness_requests and wellness_schedules target_athlete_ids, reports config.athleteIds)
 * and ids inside other JSON. Images of deleted form reviews: run `npm run media:sweep-orphans` afterwards.
 *
 * Prints counts only: no names, emails or ids. Everything runs in one transaction; the dry run is read only.
 *
 * Usage, with the code of the release that is deployed on that database:
 *   1. DATABASE_URL="..." npx tsx scripts/clean-orphan-rows.ts            # dry run (default)
 *   2. Review the counts and back up the database: deleted rows come back only from a backup.
 *   3. DATABASE_URL="..." npx tsx scripts/clean-orphan-rows.ts --apply
 */

import { pathToFileURL } from 'url';
import { is, sql } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { db } from '../packages/api/db';
import * as schema from '../packages/shared/schema';

const HISTORY = 'measurements are kept as history by design (schema/tables/measurements.ts)';
const ACTOR = 'says who did it, the row is not about them';
const AUDIT = 'audit record, retained';

/** Columns that name a person without a foreign key: 'delete', or why their orphans stay. */
const NO_FOREIGN_KEY: Record<string, string> = {
  'wellness_responses.user_id': 'delete',
  'event_registrations.user_id': 'delete',
  'sprint_fv_profiles.user_id': 'delete',
  'sprint_fv_profiles.submitted_by': ACTOR,
  'measurements.user_id': HISTORY,
  'measurements.submitted_by': ACTOR,
  'measurements.verified_by': ACTOR,
  'measurements.global_athlete_id': HISTORY,
  'import_batches.created_by': ACTOR,
  'import_batches.committed_by': ACTOR,
  'import_batches.rolled_back_by': ACTOR,
  'wellness_schedules.created_by': ACTOR,
  'organizations.mcp_notice_accepted_by': ACTOR,
  'data_deletion_requests.processed_by': AUDIT,
  'coppa_audit_log.actor_user_id': AUDIT,
  'coppa_audit_log.athlete_user_id': AUDIT,
};

/** Kept although a foreign key would delete them. */
const RETAINED: Record<string, string> = {
  'waiver_records.athlete_id': 'waiver, retained',
  'waiver_submissions.athlete_user_id': 'waiver, retained',
  'parental_consents.athlete_user_id': 'parental consent, retained for audit',
};

const NAMES_A_PERSON = /(^|_)(user|athlete|player|author|actor)_id$|_by$/;

export interface UserColumn {
  name: string;
  table: string;
  column: string;
  target: 'users' | 'global_athletes';
  /** Why its orphans stay; undefined when they are deleted */
  keep?: string;
}

export interface OrphanCount {
  name: string;
  orphans: number;
  placeholders: number;
  changed: number;
  keep?: string;
}

/** Every column of the schema that names a user or global athlete, with its rule. */
export function userColumns(): UserColumn[] {
  const result: UserColumn[] = [];
  for (const table of (Object.values(schema) as unknown[]).filter((t): t is PgTable => is(t, PgTable))) {
    const config = getTableConfig(table);
    for (const { name: column } of config.columns) {
      const name = `${config.name}.${column}`;
      const key = config.foreignKeys.find((k) => {
        const { columns, foreignTable } = k.reference();
        return columns.length === 1 && columns[0].name === column && ['users', 'global_athletes'].includes(getTableConfig(foreignTable).name);
      });
      if (!key && !NAMES_A_PERSON.test(column)) continue;
      const rule = NO_FOREIGN_KEY[name];
      if (!key && !rule) throw new Error(`${name} names a person but has no rule: add it to NO_FOREIGN_KEY`);
      const keep = RETAINED[name]
        ?? (key ? (key.onDelete === 'set null' ? 'optional link (ON DELETE SET NULL)' : undefined) : (rule === 'delete' ? undefined : rule));
      const target = key ? getTableConfig(key.reference().foreignTable).name : column.endsWith('global_athlete_id') ? 'global_athletes' : 'users';
      result.push({ name, table: config.name, column, target: target as UserColumn['target'], keep });
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

type Executor = Pick<typeof db, 'execute'>;

const isUuid = (value: ReturnType<typeof sql>) => sql`${value} ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'`;

const missing = (value: ReturnType<typeof sql>, target: UserColumn['target']) =>
  sql`${value} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${sql.identifier(target)} p WHERE p.id::text = ${value})`;

const reportAthlete = sql`(r.config->>'athleteId')`;
const orphanReport = (type: string) => sql`r.report_type = ${type} AND ${isUuid(reportAthlete)} AND ${missing(reportAthlete, 'users')}`;
const HAS_TEXT = sql`(r.coach_notes IS NOT NULL OR r.result_notes IS NOT NULL OR r.coaching_insights IS NOT NULL
  OR EXISTS (SELECT 1 FROM report_snapshots s WHERE s.report_id = r.id))`;

/** Count the orphans of every column and, with apply, delete those without a reason to keep them. */
export async function cleanOrphans(executor: Executor, apply: boolean): Promise<OrphanCount[]> {
  const one = async <T>(query: ReturnType<typeof sql>) => (await executor.execute(query) as unknown as T[])[0];
  const count = async (query: ReturnType<typeof sql>) => (await one<{ n: number }>(query)).n;
  const result: OrphanCount[] = [];

  const evals = await count(sql`SELECT count(*)::int AS n FROM reports r WHERE ${orphanReport('eval')}`);
  const individuals = await count(sql`SELECT count(*)::int AS n FROM reports r WHERE ${orphanReport('individual')} AND ${HAS_TEXT}`);
  let evalsDeleted = 0;
  let individualsCleared = 0;
  if (apply) {
    evalsDeleted = await count(sql`
      WITH d AS (DELETE FROM reports r WHERE ${orphanReport('eval')} RETURNING 1) SELECT count(*)::int AS n FROM d`);
    individualsCleared = await count(sql`
      WITH u AS (
        UPDATE reports r SET coach_notes = NULL, result_notes = NULL, coaching_insights = NULL,
          coaching_insights_generated_at = NULL, coaching_insights_model = NULL
        WHERE ${orphanReport('individual')} AND ${HAS_TEXT} RETURNING r.id
      ), d AS (DELETE FROM report_snapshots s USING u WHERE s.report_id = u.id)
      SELECT count(*)::int AS n FROM u`);
  }
  result.push(
    { name: 'reports.config.athleteId (eval: deleted)', orphans: evals, placeholders: 0, changed: evalsDeleted },
    { name: 'reports.config.athleteId (individual: text and public copies cleared)', orphans: individuals, placeholders: 0, changed: individualsCleared },
  );

  for (const { name, table, column, target, keep } of userColumns()) {
    const from = sql.identifier(table);
    const value = sql`t.${sql.identifier(column)}::text`;
    const { orphans, placeholders } = (await one<{ orphans: number; placeholders: number }>(sql`
      SELECT count(*) FILTER (WHERE ${isUuid(value)})::int AS orphans, count(*) FILTER (WHERE NOT ${isUuid(value)})::int AS placeholders
      FROM ${from} t WHERE ${missing(value, target)}`));
    const changed = apply && keep === undefined && orphans > 0
      ? await count(sql`
          WITH d AS (DELETE FROM ${from} t WHERE ${isUuid(value)} AND ${missing(value, target)} RETURNING 1)
          SELECT count(*)::int AS n FROM d`)
      : 0;
    result.push({ name, orphans, placeholders, changed, keep });
  }
  return result;
}

async function main() {
  const unknown = process.argv.slice(2).filter((arg) => arg !== '--apply');
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown.join(' ')}. The only option is --apply`);
  const apply = process.argv.includes('--apply');
  const rows = await db.transaction((tx) => cleanOrphans(tx, apply), { accessMode: apply ? 'read write' : 'read only' });

  const found = rows.filter((r) => r.orphans > 0 || r.placeholders > 0);
  console.log(`Checked ${rows.length} references to a person; ${found.length} have rows without that person.`);
  const show = (list: OrphanCount[]) => console.table(list.map(({ name, orphans, placeholders, changed, keep }) =>
    ({ reference: name, orphans, placeholders, ...(apply && keep === undefined ? { cleaned: changed } : {}), ...(keep ? { kept: keep } : {}) })));
  console.log(apply ? 'Cleaned:' : 'Would be cleaned:');
  show(found.filter((r) => r.keep === undefined));
  console.log('Kept:');
  show(found.filter((r) => r.keep !== undefined));
  if (!apply) console.log('Dry run: nothing changed. Back up the database, then re-run with --apply.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
