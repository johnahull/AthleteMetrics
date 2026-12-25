/**
 * Migration 0200: void columns on waiver_records (AM-FEAT-038 PR 6). That they match the Drizzle schema is checked by
 * 0199-session-tables.test.ts. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0200_add_waiver_void';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0200: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('down removes the columns and the tracking row, up adds them again and can run twice', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const columns = async () => (await tx`SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'waiver_records' AND column_name IN ('signed_by_guardian', 'voided_at', 'voided_by') ORDER BY 1`).map((r: any) => r.column_name);
      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect(await columns()).toEqual([]);
      expect([...await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`]).toEqual([]);
      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await columns()).toEqual(['signed_by_guardian', 'voided_at', 'voided_by']);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
