/**
 * Migration 0207: the evaluation settings of an organization, requests without an injury answer, and evaluation_refund_checks
 * (AM-FEAT-038). Compares what db:push made with what the SQL file makes. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0207_add_evaluation_policies';
const TABLES = ['evaluation_requests', 'evaluation_refund_checks', 'session_settings'];

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0207: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('down marks a missing injury answer as "not sure", up makes what the Drizzle schema declares and can run twice', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const shape = async () => ({
        columns: [...await tx`SELECT table_name, column_name, data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ANY(${TABLES}) ORDER BY 1, 2`],
        constraints: [...await tx`SELECT conrelid::regclass::text AS on_table, CASE WHEN contype IN ('f', 'p') THEN '' ELSE conname END AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid IN (SELECT to_regclass(t) FROM unnest(${TABLES}::text[]) t) AND contype IN ('p', 'f', 'u', 'c') ORDER BY 1, 2, 3`],
        indexes: [...await tx`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'evaluation_refund_checks' AND indexname NOT LIKE '%\\_pkey' ORDER BY 1`],
      });
      const declared = await shape();
      expect(declared.columns.map((c) => c.column_name)).toEqual(expect.arrayContaining(['evaluation_hold_hours', 'evaluation_asks_injury', 'marked_at']));

      const org = crypto.randomUUID();
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0207 ${org}`})`;
      await tx`INSERT INTO session_settings (organization_id) VALUES (${org})`;
      const [place] = await tx`INSERT INTO session_locations (organization_id, public_area, address) VALUES (${org}, 'Austin', 'x') RETURNING id`;
      const [session] = await tx`INSERT INTO training_sessions (organization_id, name, levels, location_id, session_date, start_time, end_time, time_zone, spots, booking_mode)
        VALUES (${org}, 'Evaluation', ARRAY['high_school'], ${place.id}, '2027-01-05', '17:00', '18:05', 'America/Chicago', 1, 'request') RETURNING id`;
      const ask = (status: string, email: string | null, injury: string | null) => tx`INSERT INTO evaluation_requests
        (organization_id, session_id, status, contact_email, contact_phone, athlete_first_name, athlete_last_name, birth_date, sport, injury_answer, confirm_token_hash, confirmed_at)
        VALUES (${org}, ${session.id}, ${status}, ${email}, ${email && '555-0100'}, 'A', 'B', '2012-01-01', 'Soccer', ${injury}, ${crypto.randomUUID()}, now())`;
      await ask('requested', 'a@example.com', null);
      await ask('requested', 'b@example.com', 'no');
      await ask('booked', null, null);
      await expect(tx.savepoint((sp: any) => sp`UPDATE evaluation_requests SET contact_phone = NULL WHERE contact_email = 'b@example.com'`)).rejects.toMatchObject({ constraint_name: 'evaluation_requests_contact_kept' });
      for (const hours of [23, 169]) {
        await expect(tx.savepoint((sp: any) => sp`UPDATE session_settings SET evaluation_hold_hours = ${hours} WHERE organization_id = ${org}`)).rejects.toMatchObject({ constraint_name: 'session_settings_evaluation_hold_hours_valid' });
      }

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      const down = await shape();
      expect(down.columns.map((c) => c.column_name)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(evaluation_hold_hours|evaluation_asks_injury|marked_at)$/)]));
      expect([...await tx`SELECT contact_email, injury_answer FROM evaluation_requests WHERE organization_id = ${org} ORDER BY 1`])
        .toEqual([{ contact_email: 'a@example.com', injury_answer: 'not_sure' }, { contact_email: 'b@example.com', injury_answer: 'no' }, { contact_email: null, injury_answer: null }]);
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await shape()).toEqual(declared);
      expect([...await tx`SELECT evaluation_hold_hours, evaluation_asks_injury FROM session_settings WHERE organization_id = ${org}`]).toEqual([{ evaluation_hold_hours: 72, evaluation_asks_injury: true }]);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
