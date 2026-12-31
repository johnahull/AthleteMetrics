/**
 * Migration 0213: indexes from 0000-0013 that no runner applies. Runs in a rolled-back transaction on a disposable
 * database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0213_add_baseline_indexes';
const INDEXES = [...read(`${NAME}.sql`).matchAll(/^CREATE INDEX IF NOT EXISTS (\w+)/gm)].map((m) => m[1]);

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0213: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('creates every index, can run twice, and down removes them', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const present = async () => (await tx`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ${tx(INDEXES)}`).length;

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await present()).toBe(INDEXES.length);

      await tx.unsafe(read(`${NAME}_down.sql`));
      expect(await present()).toBe(0);
      expect(await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`).toHaveLength(0);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(INDEXES).toHaveLength(10);
      expect(await present()).toBe(10);
      throw ROLLBACK;
    }).catch((e: unknown) => { if (e !== ROLLBACK) throw e; });
  });
});
