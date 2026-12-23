/**
 * Migration 0203: session_locations.map_url, and an optional address (AM-FEAT-038). Compares the table db:push
 * made with the one the SQL file makes. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0203_add_location_map_link';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0203: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('down keeps every place in the address, up makes what the Drizzle schema declares and can run twice', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const table = async () => ({
        columns: [...await tx`SELECT column_name, data_type, is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'session_locations' AND column_name IN ('address', 'map_url') ORDER BY 1`],
        checks: [...await tx`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'session_locations'::regclass AND contype = 'c' ORDER BY 1`],
      });
      const declared = await table();
      expect(declared.columns.map((c: any) => c.is_nullable)).toEqual(['YES', 'YES']);
      expect(declared.checks).toHaveLength(1);

      const org = crypto.randomUUID();
      await tx`INSERT INTO organizations (id, name) VALUES (${org}, ${`mig0203 ${org}`})`;
      const add = (address: string | null, mapUrl: string | null) =>
        tx.savepoint((sp: any) => sp`INSERT INTO session_locations (organization_id, public_area, address, map_url) VALUES (${org}, 'Austin', ${address}, ${mapUrl})`);
      await add('1 Track Rd', 'https://example.com/both');
      await add(null, 'https://example.com/only');
      await expect(add(null, null)).rejects.toMatchObject({ code: '23514' });

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect(await table()).toEqual({ columns: [{ column_name: 'address', data_type: 'text', is_nullable: 'NO' }], checks: [] });
      expect([...await tx`SELECT address FROM session_locations WHERE organization_id = ${org} ORDER BY 1`].map((r: any) => r.address)).toEqual(['1 Track Rd', 'https://example.com/only']);
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await table()).toEqual(declared);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
