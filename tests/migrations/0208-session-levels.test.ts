/**
 * Migration 0208: levels instead of youth or adult, and the override wrong_level (AM-FEAT-038). Compares what db:push made
 * with what the SQL file makes. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0208_session_levels';
const TABLES = ['training_programs', 'training_sessions', 'program_enrollments', 'session_bookings'];

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0208: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('down keeps only adult or youth and forgets the override, up makes what the Drizzle schema declares and can run twice', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const shape = async () => ({
        columns: [...await tx`SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ANY(${TABLES}) ORDER BY 1, 2`],
        checks: [...await tx`SELECT conrelid::regclass::text AS on_table, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid IN (SELECT to_regclass(t) FROM unnest(${TABLES}::text[]) t) AND contype = 'c' ORDER BY 1, 2`],
      });
      const declared = await shape();

      const org = crypto.randomUUID();
      const athlete = crypto.randomUUID();
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0208 ${org}`})`;
      await tx`INSERT INTO users (id, username, first_name, last_name, full_name, password, emails) VALUES (${athlete}, ${athlete}, 'A', 'B', 'A B', 'x', ARRAY[${`${athlete}@example.com`}])`;
      const [place] = await tx`INSERT INTO session_locations (organization_id, public_area, address) VALUES (${org}, 'Austin', 'x') RETURNING id`;
      const add = (name: string, levels: string[]) => tx`INSERT INTO training_sessions (organization_id, name, levels, location_id, session_date, start_time, end_time, time_zone, spots, booking_mode)
        VALUES (${org}, ${name}, ${levels}, ${place.id}, '2027-01-05', '17:00', '18:05', 'America/Chicago', 1, 'open') RETURNING id`;
      const [adults] = await add('adults', ['adult']);
      await add('mixed', ['high_school', 'adult']);
      await add('school', ['middle_school', 'high_school']);
      for (const levels of [[], ['youth']]) {
        await expect(tx.savepoint((sp: any) => sp`UPDATE training_sessions SET levels = ${levels} WHERE id = ${adults.id}`)).rejects.toMatchObject({ constraint_name: 'training_sessions_levels_valid' });
      }
      const [program] = await tx`INSERT INTO training_programs (organization_id, name, weeks, levels) VALUES (${org}, 'P', 8, ARRAY['adult']) RETURNING id`;
      const overrides = ['paused', 'wrong_level'];
      await tx`INSERT INTO session_bookings (organization_id, session_id, athlete_id, overrides) VALUES (${org}, ${adults.id}, ${athlete}, ${overrides})`;
      await tx`INSERT INTO program_enrollments (organization_id, program_id, athlete_id, start_date, end_date, overrides) VALUES (${org}, ${program.id}, ${athlete}, '2027-01-05', '2027-03-02', ${overrides})`;

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect((await shape()).columns.map((c) => c.column_name)).not.toContain('levels');
      expect([...await tx`SELECT name, age_group FROM training_sessions WHERE organization_id = ${org} ORDER BY 1`])
        .toEqual([{ name: 'adults', age_group: 'adult' }, { name: 'mixed', age_group: 'youth' }, { name: 'school', age_group: 'youth' }]);
      expect([...await tx`SELECT age_group FROM training_programs WHERE organization_id = ${org}`]).toEqual([{ age_group: 'adult' }]);
      for (const table of ['session_bookings', 'program_enrollments']) {
        expect([...await tx`SELECT overrides FROM ${tx(table)} WHERE organization_id = ${org}`], table).toEqual([{ overrides: ['paused'] }]);
      }
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx`UPDATE training_sessions SET levels = ARRAY['middle_school', 'adult'] WHERE organization_id = ${org} AND name = 'mixed'`;
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await shape()).toEqual(declared);
      expect([...await tx`SELECT name, levels FROM training_sessions WHERE organization_id = ${org} ORDER BY 1`]).toEqual([
        { name: 'adults', levels: ['adult'] }, { name: 'mixed', levels: ['middle_school', 'adult'] }, { name: 'school', levels: ['middle_school', 'high_school'] },
      ]);
      expect([...await tx`SELECT levels FROM training_programs WHERE organization_id = ${org}`]).toEqual([{ levels: ['adult'] }]);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
