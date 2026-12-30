/**
 * Migration 0214: the family's answer on session_bookings (AM-FEAT-038). Compares what db:push made with what the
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
const NAME = '0214_add_booking_reply';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0214: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('makes what the Drizzle schema declares, can run twice, keeps the rules, and down keeps the bookings', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const table = async () => ({
        columns: [...await tx`SELECT column_name, data_type, is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'session_bookings' AND (column_name LIKE 'reply%' OR column_name = 'replied_at') ORDER BY 1`],
        checks: [...await tx`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'session_bookings'::regclass AND conname LIKE 'session_bookings_reply%' ORDER BY 1`],
      });
      const declared = await table();
      expect([declared.columns.length, declared.checks.length]).toEqual([3, 2]);

      const [org, location, session] = Array.from({ length: 3 }, () => crypto.randomUUID());
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0214 ${org}`})`;
      await tx`INSERT INTO session_locations (id, organization_id, public_area, address) VALUES (${location}, ${org}, 'Austin', '1 Track Rd')`;
      await tx`INSERT INTO training_sessions (id, organization_id, name, levels, location_id, session_date, start_time, end_time, time_zone, spots, booking_mode)
        VALUES (${session}, ${org}, 'S', '{high_school}', ${location}, '2027-01-05', '17:00', '18:00', 'America/Chicago', 4, 'open')`;
      const book = async () => {
        const id = crypto.randomUUID();
        await tx`INSERT INTO users (id, username, first_name, last_name, full_name, password) VALUES (${id}, ${`mig0214_${id}`}, 'A', 'B', 'A B', 'x')`;
        await tx`INSERT INTO session_bookings (organization_id, session_id, athlete_id) VALUES (${org}, ${session}, ${id})`;
        return id;
      };
      const [first] = [await book(), await book()];
      const T = '2027-01-05T23:00:00Z';
      const answer = (reply: string | null, startsAt: string | null, at: string | null) => tx.savepoint((sp: any) => sp`
        UPDATE session_bookings SET reply = ${reply}, reply_starts_at = ${startsAt}, replied_at = ${at} WHERE athlete_id = ${first}`);
      const rules = async () => {
        await answer('yes', T, T);
        await answer('no', T, T);
        await answer(null, null, null);
        for (const bad of [['maybe', T, T], ['yes', null, T], ['yes', T, null], [null, T, T]] as Array<Parameters<typeof answer>>) await expect(answer(...bad)).rejects.toMatchObject({ code: '23514' });
      };
      await rules();

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect(await table()).toEqual({ columns: [], checks: [] });
      expect(await tx`SELECT 1 FROM session_bookings WHERE organization_id = ${org}`).toHaveLength(2);
      expect(await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`).toHaveLength(0);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await table()).toEqual(declared);
      await rules();
      throw ROLLBACK;
    }).catch((e: unknown) => { if (e !== ROLLBACK) throw e; });
  });
});
