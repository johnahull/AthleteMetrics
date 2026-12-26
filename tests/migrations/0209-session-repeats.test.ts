/**
 * Migration 0209: training_sessions.repeat_id and repeat_slot (AM-FEAT-038). Compares what db:push made with what the
 * SQL file makes. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0209_add_session_repeats';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0209: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('makes what the Drizzle schema declares, can run twice, keeps the rules, and down keeps the sessions', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const table = async () => ({
        columns: [...await tx`SELECT column_name, data_type, character_maximum_length, is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'training_sessions' AND column_name LIKE 'repeat%' ORDER BY 1`],
        checks: [...await tx`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'training_sessions'::regclass AND conname LIKE 'training_sessions_repeat%' ORDER BY 1`],
        indexes: [...await tx`SELECT indexdef FROM pg_indexes WHERE tablename = 'training_sessions' AND indexname LIKE '%repeat%'`],
      });
      const declared = await table();
      expect([declared.columns.length, declared.checks.length, declared.indexes.length]).toEqual([2, 3, 1]);

      const [org, location, program, repeat] = Array.from({ length: 4 }, () => crypto.randomUUID());
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0209 ${org}`})`;
      await tx`INSERT INTO session_locations (id, organization_id, public_area, address) VALUES (${location}, ${org}, 'Austin', '1 Track Rd')`;
      await tx`INSERT INTO training_programs (id, organization_id, name, weeks, levels) VALUES (${program}, ${org}, 'P', 8, '{high_school}')`;
      const add = (repeatId: string | null, slot: number | null, programId: string | null = null) => tx.savepoint((sp: any) => sp`
        INSERT INTO training_sessions (organization_id, name, levels, location_id, session_date, start_time, end_time, time_zone, spots, booking_mode, program_id, repeat_id, repeat_slot)
        VALUES (${org}, 'S', '{high_school}', ${location}, '2027-01-05', '17:00', '18:00', 'America/Chicago', 4, 'coach_assigned', ${programId}, ${repeatId}, ${slot})`);
      const rules = async () => {
        await add(null, null);
        await add(repeat, 0);
        await add(repeat, 13);
        for (const bad of [[repeat, null], [null, 0], [repeat, 14], [repeat, -1], [repeat, 0, program]] as Array<Parameters<typeof add>>) await expect(add(...bad)).rejects.toMatchObject({ code: '23514' });
      };
      await rules();

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect(await table()).toEqual({ columns: [], checks: [], indexes: [] });
      expect(await tx`SELECT 1 FROM training_sessions WHERE organization_id = ${org}`).toHaveLength(3);
      expect(await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`).toHaveLength(0);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await table()).toEqual(declared);
      await rules();
      throw ROLLBACK;
    }).catch((e: unknown) => { if (e !== ROLLBACK) throw e; });
  });
});
