/**
 * Migration 0189: athlete_form_reviews + notification_preferences.push_form_reviews / email_form_reviews.
 * The SQL file and the Drizzle table must agree (CI builds its DB with db:push). Runs in a rolled-back transaction
 * on a disposable DB.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import postgres from 'postgres';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { athleteFormReviews, notificationPreferences } from '@shared/schema';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const UP = read('0189_add_athlete_form_reviews.sql');
const DOWN = read('0189_add_athlete_form_reviews_down.sql');
const UP_0193 = read('0193_add_form_review_run_link.sql');
const UP_0194 = read('0194_add_form_review_image.sql');

// Added after 0189 by migrations 0193 and 0194
const ADDED_LATER = ['include_on_reports', 'run_id', 'session_date', 'has_image'];
const drizzleColumns = (table: any) => Object.values(getTableColumns(table)).map((c: any) => c.name as string).sort();

describe('migration 0189 SQL text agrees with the Drizzle definitions', () => {
  it('CREATE TABLE lists exactly the Drizzle columns', () => {
    const body = UP.match(/CREATE TABLE IF NOT EXISTS athlete_form_reviews \(([\s\S]*?)\n\);/)![1];
    const cols = body.split('\n').map((l) => l.trim().match(/^([a-z_]+)\s+(VARCHAR|TEXT|BOOLEAN|DATE|TIMESTAMP)/)?.[1]).filter(Boolean) as string[];
    expect(cols.sort()).toEqual(drizzleColumns(athleteFormReviews).filter((c) => !ADDED_LATER.includes(c)));
    expect(getTableName(athleteFormReviews)).toBe('athlete_form_reviews');
  });

  it('adds both notification preference columns idempotently', () => {
    for (const c of ['push_form_reviews', 'email_form_reviews']) {
      expect(UP).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS ${c} boolean DEFAULT true NOT NULL`, 'i'));
      expect(drizzleColumns(notificationPreferences)).toContain(c);
    }
  });
});

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

class Rollback extends Error {}

describe.skipIf(!isDisposableTestDb)('Migration 0189 against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  const cols = async (tx: any, table: string) =>
    (await tx`SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_name = ${table} ORDER BY column_name`) as any[];

  it('creates the table and columns, is re-runnable, matches the Drizzle names, and the down migration removes the table', async () => {
    try {
      await sql.begin(async (tx: any) => {
        await tx.unsafe(DOWN);
        expect(await cols(tx, 'athlete_form_reviews')).toEqual([]);
        await tx.unsafe(UP);
        await tx.unsafe(UP);
        await tx.unsafe(UP_0193); // the Drizzle table also has the 0193 and 0194 columns
        await tx.unsafe(UP_0194);
        expect((await cols(tx, 'athlete_form_reviews')).map((c) => c.column_name)).toEqual(drizzleColumns(athleteFormReviews));
        const prefs = (await cols(tx, 'notification_preferences')).filter((c) => /form_reviews$/.test(c.column_name));
        expect(prefs.map((c) => `${c.column_name}:${c.is_nullable}`)).toEqual(['email_form_reviews:NO', 'push_form_reviews:NO']);
        await tx.unsafe(DOWN);
        expect(await cols(tx, 'athlete_form_reviews')).toEqual([]);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  });
});
