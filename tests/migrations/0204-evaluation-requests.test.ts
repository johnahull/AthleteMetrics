/**
 * Migration 0204: evaluation_requests, booking_mode 'request' and four session settings (AM-FEAT-038). Compares what
 * db:push made with what the SQL file makes. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0204_add_evaluation_requests';
const SETTINGS = ['message_after_request', 'after_request_url', 'message_after_approval', 'payment_url'];

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0204: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('down keeps the sessions as coach-assigned, up makes what the Drizzle schema declares and can run twice', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const shape = async () => ({
        columns: [...await tx`SELECT column_name, data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'evaluation_requests' ORDER BY 1`],
        constraints: [...await tx`SELECT CASE WHEN contype IN ('f', 'p') THEN '' ELSE conname END AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = to_regclass('evaluation_requests') AND contype IN ('p', 'f', 'u', 'c') ORDER BY 1, 2`],
        indexes: [...await tx`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'evaluation_requests' AND indexname NOT LIKE '%\\_pkey' ORDER BY 1`],
        settings: [...await tx`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'session_settings' AND column_name = ANY(${SETTINGS}) ORDER BY 1`],
        mode: [...await tx`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'training_sessions_booking_mode_valid'`],
      });
      const declared = await shape();
      expect(declared.columns.length).toBeGreaterThan(0);
      expect(declared.settings).toHaveLength(4);
      expect(declared.mode[0].def).toContain('request');

      const org = crypto.randomUUID();
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0204 ${org}`})`;
      const [place] = await tx`INSERT INTO session_locations (organization_id, public_area, address) VALUES (${org}, 'Austin', 'x') RETURNING id`;
      await tx`INSERT INTO training_sessions (organization_id, name, levels, location_id, session_date, start_time, end_time, time_zone, spots, booking_mode)
        VALUES (${org}, 'Evaluation', ARRAY['high_school'], ${place.id}, '2027-01-05', '17:00', '18:05', 'America/Chicago', 1, 'request')`;

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      const down = await shape();
      expect([down.columns, down.settings]).toEqual([[], []]);
      expect(down.mode[0].def).not.toContain('request');
      expect([...await tx`SELECT booking_mode FROM training_sessions WHERE organization_id = ${org}`]).toEqual([{ booking_mode: 'coach_assigned' }]);
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      for (const later of ['0205_add_evaluation_approval.sql', '0206_add_evaluation_invitations.sql', '0207_add_evaluation_policies.sql']) await tx.unsafe(read(later)); // change evaluation_requests
      expect(await shape()).toEqual(declared);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
