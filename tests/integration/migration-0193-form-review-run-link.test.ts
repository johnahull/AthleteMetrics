/**
 * Migration 0193: athlete_form_reviews.session_date / run_id / include_on_reports + CHECK + index (AM-FEAT-035).
 * The SQL file and the Drizzle table must agree (CI builds its DB with db:push). Runs in a rolled-back transaction
 * on a disposable DB.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import postgres from 'postgres';
import { getTableColumns } from 'drizzle-orm';
import { athleteFormReviews } from '@shared/schema';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const UP = read('0193_add_form_review_run_link.sql');
const DOWN = read('0193_add_form_review_run_link_down.sql');
const NEW_COLUMNS = ['include_on_reports', 'run_id', 'session_date'];

describe('migration 0193 SQL text agrees with the Drizzle definition', () => {
  it('adds exactly the three columns, idempotently, and the Drizzle table has them', () => {
    const added = [...UP.matchAll(/ADD COLUMN IF NOT EXISTS ([a-z_]+)/g)].map((m) => m[1]).sort();
    expect(added).toEqual(NEW_COLUMNS);
    const names = Object.values(getTableColumns(athleteFormReviews)).map((c: any) => c.name as string);
    for (const c of NEW_COLUMNS) expect(names).toContain(c);
  });

  it('include_on_reports is NOT NULL DEFAULT false, the other two are nullable', () => {
    expect(UP).toMatch(/include_on_reports BOOLEAN NOT NULL DEFAULT false/);
    const cols = getTableColumns(athleteFormReviews) as any;
    expect(cols.includeOnReports.notNull).toBe(true);
    expect(cols.sessionDate.notNull).toBe(false);
    expect(cols.runId.notNull).toBe(false);
  });
});

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

class Rollback extends Error {}

describe.skipIf(!isDisposableTestDb)('Migration 0193 against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  const cols = async (tx: any) =>
    (await tx`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'athlete_form_reviews' AND column_name = ANY(${NEW_COLUMNS}) ORDER BY column_name`) as any[];

  it('applies, is re-runnable, enforces the CHECK, and the down migration removes it all', async () => {
    try {
      await sql.begin(async (tx: any) => {
        await tx.unsafe(DOWN);
        expect(await cols(tx)).toEqual([]);
        await tx.unsafe(UP);
        await tx.unsafe(UP);
        expect((await cols(tx)).map((c) => `${c.column_name}:${c.is_nullable}`)).toEqual(['include_on_reports:NO', 'run_id:YES', 'session_date:YES']);
        const [{ n }] = await tx`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'athlete_form_reviews_run_needs_session'`;
        expect(n).toBe(1);
        await tx.unsafe(DOWN);
        expect(await cols(tx)).toEqual([]);
        const [{ n: after }] = await tx`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'athlete_form_reviews_run_needs_session'`;
        expect(after).toBe(0);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  });
});
