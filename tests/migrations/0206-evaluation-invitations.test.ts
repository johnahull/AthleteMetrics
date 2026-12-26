/**
 * Migration 0206: a coach's invitation in evaluation_requests (AM-FEAT-038). Compares what db:push made with what the SQL file makes. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0206_add_evaluation_invitations';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0206: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('works while 0207 is applied: down deletes open invitations and keeps booked ones and requests without an injury answer, up makes what the Drizzle schema declares and can run twice', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const shape = async () => ({
        columns: [...await tx`SELECT column_name, data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'evaluation_requests' ORDER BY 1`],
        checks: [...await tx`SELECT CASE WHEN contype = 'f' THEN '' ELSE conname END AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = to_regclass('evaluation_requests') AND contype IN ('c', 'f') ORDER BY 1, 2`],
      });
      const declared = await shape();
      expect(declared.columns.map((c) => c.column_name)).toEqual(expect.arrayContaining(['invited_by', 'invitation', 'known_matches']));

      const org = crypto.randomUUID();
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0206 ${org}`})`;
      const [place] = await tx`INSERT INTO session_locations (organization_id, public_area, address) VALUES (${org}, 'Austin', 'x') RETURNING id`;
      const [session] = await tx`INSERT INTO training_sessions (organization_id, name, levels, location_id, session_date, start_time, end_time, time_zone, spots, booking_mode)
        VALUES (${org}, 'Evaluation', ARRAY['high_school'], ${place.id}, '2027-01-05', '17:00', '18:05', 'America/Chicago', 1, 'request') RETURNING id`;
      const add = (status: string, email: string, phone: string | null) => tx`INSERT INTO evaluation_requests
        (organization_id, session_id, status, contact_email, contact_phone, athlete_first_name, athlete_last_name, birth_date, sport, injury_answer, confirm_token_hash, confirmed_at, hold_until, invitation, closed_at)
        VALUES (${org}, ${session.id}, ${status}, ${email}, ${phone}, 'A', 'B', '2012-01-01', ${phone && 'Soccer'}, ${phone && 'no'}, ${crypto.randomUUID()}, ${status === 'invited' || status === 'declined' ? null : '2027-01-01'}, ${status === 'awaiting_payment' ? '2027-01-04' : null}, ${!phone}, ${status === 'declined' ? '2027-01-01' : null})`;
      await add('invited', 'a@example.com', null);
      await add('declined', 'e@example.com', null); // withdrawn
      await add('awaiting_payment', 'b@example.com', null);
      await add('booked', 'c@example.com', null);
      await add('requested', 'd@example.com', '555-0100');
      await add('requested', 'f@example.com', '555-0100');
      await tx`UPDATE evaluation_requests SET injury_answer = NULL WHERE contact_email = 'f@example.com'`; // 0207 allows it
      await expect(tx.savepoint((sp: any) => sp`UPDATE evaluation_requests SET contact_phone = NULL WHERE contact_email = 'd@example.com'`)).rejects.toMatchObject({ constraint_name: 'evaluation_requests_contact_kept' });

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect([...await tx`SELECT status, sport FROM evaluation_requests WHERE organization_id = ${org} ORDER BY 1`]).toEqual([{ status: 'booked', sport: 'Other' }, { status: 'requested', sport: 'Soccer' }, { status: 'requested', sport: 'Soccer' }]);
      expect((await shape()).columns.map((c) => c.column_name)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(invited_by|invitation|known_matches)$/)]));
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await shape()).toEqual(declared);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
