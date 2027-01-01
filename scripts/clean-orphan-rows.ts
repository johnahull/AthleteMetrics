/**
 * Count the rows that name a user (or global athlete) who no longer exists and, with --apply, clean the reports about
 * them. A soft-deleted user, and one whose data was removed on a parent's request (COPPA), still has a users row, so
 * their rows are not orphans and are never touched.
 *
 * Every column that names a person is found in the Drizzle schema. What happens to its orphans:
 *   - ON DELETE CASCADE or no action: the database refuses such orphans, so a count above 0 means that this database
 *     lacks the foreign key. --apply then changes nothing at all; find out why first.
 *   - ON DELETE SET NULL: kept. The column says who did something, or the row outlives the person on purpose.
 *   - no foreign key: kept, for the reason in NO_FOREIGN_KEY. A column without one stops the script.
 *   - RETAINED: kept, whatever the foreign key says (waivers, consents, audit trails).
 * Reports name their athlete in config.athleteId: eval reports are deleted; an individual report stays and loses its
 * notes, AI insights and public copies (coppa-deletion-service.ts, steps 4b-2 and 4c, deletes both).
 * An id that is not a UUID is a placeholder (a public wellness form stores 'magic-link-submission'): counted apart.
 *
 * Not covered: lists of athlete ids (wellness_requests and wellness_schedules target_athlete_ids, reports config.athleteIds)
 * and ids inside other JSON. Images of deleted form reviews: run `npm run media:sweep-orphans` afterwards.
 *
 * Prints the database name and host and counts only: no user, password, names, emails or ids. Everything runs in one
 * transaction; the dry run is read only.
 *
 * Usage, with the code of the release that is deployed on that database:
 *   1. DATABASE_URL="..." npx tsx scripts/clean-orphan-rows.ts                  # dry run (default)
 *   2. Review the counts and back up the database: deleted rows come back only from a backup.
 *   3. DATABASE_URL="..." npx tsx scripts/clean-orphan-rows.ts --apply=<database name>
 */

import { pathToFileURL } from 'url';
import { is, sql } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { db } from '../packages/api/db';
import * as schema from '../packages/shared/schema';

const HISTORY = 'kept as history by design, like measurements';
const ACTOR = 'says who did it, the row is not about them';
const AUDIT = 'audit record, retained';

/** Columns that name a person without a foreign key, and why their orphans stay. */
const NO_FOREIGN_KEY: Record<string, string> = {
  'wellness_responses.user_id': HISTORY,
  'event_registrations.user_id': HISTORY,
  'sprint_fv_profiles.user_id': HISTORY,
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
  'global_athlete_audit_log.global_athlete_id': AUDIT,
};

const NAMES_A_PERSON = /(^|_)(user|athlete|player|author|actor)_id$|_by$/;

export interface UserColumn {
  name: string;
  table: string;
  column: string;
  target: 'users' | 'global_athletes';
  /** Why its orphans stay; undefined when a foreign key forbids them, so that any orphan stops --apply */
  keep?: string;
}

export interface OrphanCount {
  name: string;
  orphans: number;
  placeholders: number;
  changed: number;
  keep?: string;
  /** Orphans that a foreign key should have made impossible */
  blocks?: boolean;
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
        ?? (key ? (key.onDelete === 'set null' ? 'optional link (ON DELETE SET NULL)' : undefined) : rule);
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

/** Count the orphans of every column and, with apply, clean the reports, unless a foreign key column has orphans. */
export async function cleanOrphans(executor: Executor, apply: boolean): Promise<OrphanCount[]> {
  const one = async <T>(query: ReturnType<typeof sql>) => (await executor.execute(query) as unknown as T[])[0];
  const count = async (query: ReturnType<typeof sql>) => (await one<{ n: number }>(query)).n;
  const columns: OrphanCount[] = [];
  for (const { name, table, column, target, keep } of userColumns()) {
    const value = sql`t.${sql.identifier(column)}::text`;
    const { orphans, placeholders } = (await one<{ orphans: number; placeholders: number }>(sql`
      SELECT count(*) FILTER (WHERE ${isUuid(value)})::int AS orphans, count(*) FILTER (WHERE NOT ${isUuid(value)})::int AS placeholders
      FROM ${sql.identifier(table)} t WHERE ${missing(value, target)}`));
    columns.push({ name, orphans, placeholders, changed: 0, keep, blocks: keep === undefined && orphans > 0 });
  }
  const blocking = columns.filter((c) => c.blocks);
  if (apply && blocking.length > 0) {
    throw new Error(`Nothing changed. --apply refused, this database has orphans that a foreign key forbids: ${
      blocking.map((c) => `${c.name} (${c.orphans})`).join(', ')}`);
  }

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
  return [
    { name: 'reports.config.athleteId (eval: deleted)', orphans: evals, placeholders: 0, changed: evalsDeleted },
    { name: 'reports.config.athleteId (individual: text and public copies cleared)', orphans: individuals, placeholders: 0, changed: individualsCleared },
    ...columns,
  ];
}

/** Error text without values: a database error's message and detail can hold personal data. */
export function describeError(err: unknown): string {
  const wrapped = err as { cause?: unknown };
  const { code, constraint_name, message } = (wrapped?.cause ?? err) as { code?: string; constraint_name?: string; message?: string };
  if (!code) return String(message);
  return constraint_name ? `${code} ${constraint_name}` : code;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.length > 0;
  const confirmed = args.length === 1 ? /^--apply=(.+)$/.exec(args[0])?.[1] : undefined;
  if (apply && !confirmed) throw new Error('The only option is --apply=<database name>');
  const host = new URL(process.env.DATABASE_URL!).hostname;
  const rows = await db.transaction(async (tx) => {
    const [{ name }] = await tx.execute(sql`SELECT current_database() AS name`) as unknown as Array<{ name: string }>;
    console.log(`Database ${name} on ${host}`);
    if (apply && confirmed !== name) throw new Error(`--apply names another database; to clean this one use --apply=${name}`);
    return cleanOrphans(tx, apply);
  }, { accessMode: apply ? 'read write' : 'read only' });

  const found = rows.filter((r) => r.orphans > 0 || r.placeholders > 0);
  console.log(`Checked ${rows.length} references to a person; ${found.length} have rows without that person.`);
  const show = (title: string, list: OrphanCount[]) => {
    console.log(title);
    console.table(list.map(({ name, orphans, placeholders, changed, keep }) =>
      ({ reference: name, orphans, placeholders, ...(apply && changed ? { cleaned: changed } : {}), ...(keep ? { kept: keep } : {}) })));
  };
  show(apply ? 'Cleaned:' : 'Would be cleaned:', found.filter((r) => r.keep === undefined && r.blocks === undefined));
  show('Kept:', found.filter((r) => r.keep !== undefined));
  const blocking = found.filter((r) => r.blocks);
  if (blocking.length > 0) show('Orphans that a foreign key forbids (--apply will refuse):', blocking);
  if (!apply) console.log('Dry run: nothing changed. Back up the database, then re-run with --apply=<database name>.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(describeError(err));
    process.exit(1);
  });
}
