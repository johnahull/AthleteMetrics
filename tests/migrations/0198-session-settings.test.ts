/**
 * Migration 0198: session_settings (AM-FEAT-038). CI builds its DB with db:push, so the live test compares the table
 * the migration builds with the one db:push built, inside a rolled-back transaction, only on a disposable test DB.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0198_add_session_settings';
const UP = read(`${NAME}.sql`);
const DOWN = read(`${NAME}_down.sql`);

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe('Migration 0198: static analysis', () => {
  it('is idempotent, runs no BEGIN/COMMIT, and down drops the table and forgets the tracking row', () => {
    expect(UP).toMatch(/CREATE TABLE IF NOT EXISTS session_settings/);
    expect(DOWN).toMatch(/DROP TABLE IF EXISTS session_settings/);
    expect(DOWN).toContain("to_regclass('manual_migrations')");
    expect(DOWN).toMatch(new RegExp(`DELETE FROM manual_migrations WHERE migration_name = '${NAME}'`));
    for (const sql of [UP, DOWN]) expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT);/m);
  });
});

describe.skipIf(!isDisposableTestDb)('Migration 0198: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => {
    sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (sql) await sql.end();
  });

  const shape = async (tx: any) => ({
    columns: [...(await tx`SELECT column_name, data_type, character_maximum_length, is_nullable, column_default
      FROM information_schema.columns WHERE table_name = 'session_settings' ORDER BY column_name`)],
    constraints: [...(await tx`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = to_regclass('session_settings') AND contype IN ('p', 'u', 'c', 'f') ORDER BY contype, conname`)]
      // db:push and Postgres name the primary key and the foreign key differently; the definition is what counts
      .map((c: any) => (/^(PRIMARY|FOREIGN)/.test(c.def) ? c.def : `${c.conname}: ${c.def}`)),
  });

  it('builds the same table as the Drizzle schema; up is re-runnable; down drops it', async () => {
    const ROLLBACK = new Error('rollback');
    try {
      await sql.begin(async (tx: any) => {
        const pushed = await shape(tx);
        expect(pushed.columns.length).toBeGreaterThan(0);
        await tx.unsafe(DOWN);
        expect((await shape(tx)).columns).toEqual([]);
        await tx.unsafe(UP);
        await tx.unsafe(UP);
        for (const later of ['0204_add_evaluation_requests.sql', '0207_add_evaluation_policies.sql', '0210_add_billing_tables.sql']) await tx.unsafe(read(later)); // add columns to session_settings
        expect(await shape(tx)).toEqual(pushed);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
  });
});
