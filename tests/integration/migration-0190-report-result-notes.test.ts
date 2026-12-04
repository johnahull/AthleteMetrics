/** Migration 0190: reports.result_notes. Runs in a rolled-back transaction on a disposable DB. */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const UP = read('0190_add_report_result_notes.sql');
const DOWN = read('0190_add_report_result_notes_down.sql');

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

class Rollback extends Error {}

describe.skipIf(!isDisposableTestDb)('Migration 0190 against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  const cols = async (tx: any) =>
    (await tx`SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_name = 'reports' AND column_name = 'result_notes'
      ORDER BY table_name`) as Array<{ table_name: string; data_type: string }>;

  it('adds the nullable column, is re-runnable, and the down migration removes it', async () => {
    try {
      await sql.begin(async (tx: any) => {
        await tx.unsafe(DOWN);
        expect(await cols(tx)).toEqual([]);
        await tx.unsafe(UP);
        await tx.unsafe(UP);
        expect((await cols(tx)).map((c) => `${c.table_name}:${c.data_type}`)).toEqual(['reports:jsonb']);
        await tx.unsafe(DOWN);
        expect(await cols(tx)).toEqual([]);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  });
});
