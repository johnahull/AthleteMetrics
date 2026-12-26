/**
 * Migration 0205: the place an approved evaluation request keeps, its payment, and contact fields that can be cleared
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
const NAME = '0205_add_evaluation_approval';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0205: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('down frees approved requests and drops cleared ones, up makes what the Drizzle schema declares and can run twice', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const shape = async () => ({
        columns: [...await tx`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'evaluation_requests' ORDER BY 1`],
        checks: [...await tx`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = to_regclass('evaluation_requests') AND contype = 'c' ORDER BY 1`],
      });
      const declared = await shape();
      expect(declared.checks.map((c) => c.conname)).toEqual(expect.arrayContaining(['evaluation_requests_hold_until', 'evaluation_requests_payment_valid', 'evaluation_requests_contact_kept']));

      const org = crypto.randomUUID();
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0205 ${org}`})`;
      const [place] = await tx`INSERT INTO session_locations (organization_id, public_area, address) VALUES (${org}, 'Austin', 'x') RETURNING id`;
      const [session] = await tx`INSERT INTO training_sessions (organization_id, name, levels, location_id, session_date, start_time, end_time, time_zone, spots, booking_mode)
        VALUES (${org}, 'Evaluation', ARRAY['high_school'], ${place.id}, '2027-01-05', '17:00', '18:05', 'America/Chicago', 1, 'request') RETURNING id`;
      const ask = (status: string, email: string | null, hold: string | null) => tx`INSERT INTO evaluation_requests
        (organization_id, session_id, status, contact_email, contact_phone, athlete_first_name, athlete_last_name, birth_date, sport, injury_answer, confirm_token_hash, confirmed_at, hold_until)
        VALUES (${org}, ${session.id}, ${status}, ${email}, ${email && '555-0100'}, 'A', 'B', '2012-01-01', 'Soccer', ${email && 'no'}, ${crypto.randomUUID()}, now(), ${hold})`;
      await ask('awaiting_payment', 'a@example.com', '2027-01-04');
      await ask('booked', 'b@example.com', null);
      await ask('booked', null, null);

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read('0206_add_evaluation_invitations_down.sql'));
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect((await shape()).columns.map((c) => c.column_name)).not.toContain('hold_until');
      expect([...await tx`SELECT status, contact_email FROM evaluation_requests WHERE organization_id = ${org} ORDER BY 2`])
        .toEqual([{ status: 'requested', contact_email: 'a@example.com' }, { status: 'booked', contact_email: 'b@example.com' }]);
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      for (const later of ['0206_add_evaluation_invitations.sql', '0207_add_evaluation_policies.sql']) await tx.unsafe(read(later)); // change evaluation_requests
      expect(await shape()).toEqual(declared);

      // Again while 0206 and 0207 are applied, with the rows they allow
      const later = (status: string, phone: string | null) => tx`INSERT INTO evaluation_requests
        (organization_id, session_id, status, contact_email, contact_phone, athlete_first_name, athlete_last_name, birth_date, sport, confirm_token_hash, confirmed_at)
        VALUES (${org}, ${session.id}, ${status}, 'c@example.com', ${phone}, 'A', 'B', '2012-01-01', ${phone && 'Soccer'}, ${crypto.randomUUID()}, ${phone && '2027-01-01'})`;
      await later('requested', '555-0100');
      await later('invited', null);
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await shape()).toEqual(declared);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
