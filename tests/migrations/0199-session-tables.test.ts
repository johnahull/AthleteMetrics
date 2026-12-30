/**
 * Migration 0199: session and program tables (AM-FEAT-038 PR 4).
 *
 * CI builds its database with db:push, production with the migration, so the live test compares the two catalogs:
 * the tables as they stand (db:push in CI) against the tables the SQL file creates. Runs in a rolled-back transaction
 * on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0199_add_session_tables';
const TABLES = [
  'session_locations', 'training_programs', 'program_enrollments', 'session_series', 'session_standing_spots',
  'training_sessions', 'session_bookings', 'session_history', 'session_athlete_settings', 'athlete_safety_info',
  'waiver_records', 'session_email_outbox',
];
// Their tables reference the ones of 0199, so they go first
const LATER_DOWN = ['0204_add_evaluation_requests_down.sql', '0201_add_session_cancel_tokens_down.sql'];
// Drizzle cannot declare an exclusion constraint; the migration and scripts/apply-cascade-triggers.sh create it
const OVERLAP = 'program_enrollments_no_overlap';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

it('scripts/apply-cascade-triggers.sh adds the overlap constraint with the same only-if-missing block as the migration', () => {
  const block = read(`${NAME}.sql`).match(/DO \$\$\nBEGIN\n  IF NOT EXISTS[^;]*program_enrollments_no_overlap[\s\S]*?END \$\$;/)![0];
  const script = fs.readFileSync(path.resolve(__dirname, '../../scripts/apply-cascade-triggers.sh'), 'utf-8');
  expect(script).toContain(block);
  expect(script).not.toContain('DROP CONSTRAINT');
});

describe.skipIf(!isDisposableTestDb)('Migration 0199: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  const rolledBack = async (fn: (tx: any) => Promise<void>) => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  };

  const catalog = async (tx: any) => ({
    columns: [...await tx`
      SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS "notNull",
             a.attgenerated AS generated, pg_get_expr(d.adbin, d.adrelid) AS "default"
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE c.relname = ANY(${TABLES}) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY 1, 2`],
    // Foreign and primary keys are compared by definition only: Drizzle and Postgres name them differently
    constraints: [...await tx`
      SELECT c.relname AS "table", CASE WHEN k.contype IN ('f', 'p') THEN '' ELSE k.conname END AS name, pg_get_constraintdef(k.oid) AS def
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid AND c.relnamespace = 'public'::regnamespace
      WHERE c.relname = ANY(${TABLES}) AND k.conname <> ${OVERLAP} AND k.contype IN ('f', 'p', 'u', 'c') ORDER BY 1, 2, 3`],
    indexes: [...await tx`
      SELECT tablename, indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = ANY(${TABLES}) AND indexname <> ${OVERLAP} AND indexname NOT LIKE '%\\_pkey' ORDER BY 1, 2`],
  });

  it('creates exactly what the Drizzle schema declares, is re-runnable, and the down migration removes every table', async () => {
    const up = read(`${NAME}.sql`);
    const down = read(`${NAME}_down.sql`);
    await rolledBack(async (tx) => {
      const declared = await catalog(tx);
      expect(new Set(declared.columns.map((c: any) => c.table))).toEqual(new Set(TABLES));
      for (const f of LATER_DOWN) await tx.unsafe(read(f));
      await tx.unsafe(down);
      expect((await catalog(tx)).columns).toEqual([]);
      await tx.unsafe(up);
      await tx.unsafe(up);
      await tx.unsafe(read('0200_add_waiver_void.sql')); // adds columns to waiver_records
      await tx.unsafe(read('0203_add_location_map_link.sql')); // changes session_locations
      await tx.unsafe(read('0204_add_evaluation_requests.sql')); // changes training_sessions
      await tx.unsafe(read('0208_session_levels.sql')); // replaces age_group, and adds an override
      await tx.unsafe(read('0209_add_session_repeats.sql')); // changes training_sessions
      await tx.unsafe(read('0211_add_session_date_index.sql'));
      await tx.unsafe(read('0214_add_booking_reply.sql')); // adds columns to session_bookings
      expect(await catalog(tx)).toEqual(declared);
      await tx.unsafe(read(LATER_DOWN[0]));
      await tx.unsafe(down);
      expect((await catalog(tx)).columns).toEqual([]);
    });
  });

  it('queued emails can be listed by organization through an index', async () => {
    const indexed = await sql`SELECT indexname FROM pg_indexes WHERE tablename = 'session_email_outbox' AND indexdef LIKE '%(organization_id%'`;
    expect(indexed).toHaveLength(1);
  });

  it('down forgets the tracking row so the migration can be applied again', async () => {
    await rolledBack(async (tx) => {
      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      for (const f of LATER_DOWN) await tx.unsafe(read(f));
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);
    });
  });

  it('refuses overlapping enrollments of one athlete in one program, and allows a renewal or an early restart', async () => {
    await rolledBack(async (tx) => {
      for (const f of LATER_DOWN) await tx.unsafe(read(f));
      await tx.unsafe(read(`${NAME}_down.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      const [org, athlete, program, other] = Array.from({ length: 4 }, () => crypto.randomUUID());
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0199 ${org}`})`;
      await tx`INSERT INTO users (id, username, first_name, last_name, full_name, password) VALUES (${athlete}, ${`mig0199_${athlete}`}, 'A', 'B', 'A B', 'x')`;
      for (const id of [program, other]) {
        await tx`INSERT INTO training_programs (id, organization_id, name, weeks, age_group) VALUES (${id}, ${org}, 'P', 8, 'youth')`;
      }
      const enroll = (programId: string, start: string, end: string, endedOn: string | null = null) => tx.savepoint((sp: any) => sp`
        INSERT INTO program_enrollments (organization_id, program_id, athlete_id, start_date, end_date, ended_on, end_reason)
        VALUES (${org}, ${programId}, ${athlete}, ${start}, ${end}, ${endedOn}, ${endedOn && 'removed_by_coach'})`);
      await enroll(program, '2027-01-04', '2027-03-01');
      await expect(enroll(program, '2027-02-22', '2027-04-19')).rejects.toMatchObject({ code: '23P01', constraint_name: OVERLAP });
      await enroll(program, '2027-03-01', '2027-04-26'); // renewal on the exclusive end date
      await enroll(other, '2027-01-04', '2027-03-01'); // another program
      await enroll(program, '2027-05-03', '2027-06-28', '2027-05-10'); // removed after one week
      await enroll(program, '2027-05-10', '2027-07-05'); // enrolled again from that date
    });
  });
});
