/**
 * Migration 0194: athlete_form_reviews.has_image, and video_id / video_url become nullable (AM-FEAT-035 kinograms).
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
const UP = read('0194_add_form_review_image.sql');
const DOWN = read('0194_add_form_review_image_down.sql');
const COLUMNS = ['has_image', 'video_id', 'video_url'];

describe('migration 0194 SQL text agrees with the Drizzle definition', () => {
  it('adds has_image NOT NULL DEFAULT false and drops NOT NULL on both video columns', () => {
    expect(UP).toMatch(/ADD COLUMN IF NOT EXISTS has_image BOOLEAN NOT NULL DEFAULT false/);
    expect(UP).toMatch(/ALTER COLUMN video_id DROP NOT NULL/);
    expect(UP).toMatch(/ALTER COLUMN video_url DROP NOT NULL/);
    const cols = getTableColumns(athleteFormReviews) as any;
    expect(cols.hasImage.name).toBe('has_image');
    expect(cols.hasImage.notNull).toBe(true);
    expect(cols.videoId.notNull).toBe(false);
    expect(cols.videoUrl.notNull).toBe(false);
  });
});

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

class Rollback extends Error {}

describe.skipIf(!isDisposableTestDb)('Migration 0194 against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  const cols = async (tx: any) =>
    ((await tx`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'athlete_form_reviews' AND column_name = ANY(${COLUMNS}) ORDER BY column_name`) as any[])
      .map((c) => `${c.column_name}:${c.is_nullable}`);

  const rolledBack = async (fn: (tx: any) => Promise<void>) => {
    try {
      await sql.begin(async (tx: any) => { await fn(tx); throw new Rollback(); });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  };

  it('applies, is re-runnable, and the down migration restores NOT NULL and drops has_image', async () => {
    await rolledBack(async (tx) => {
      await tx.unsafe(DOWN);
      expect(await cols(tx)).toEqual(['video_id:NO', 'video_url:NO']);
      await tx.unsafe(UP);
      await tx.unsafe(UP);
      expect(await cols(tx)).toEqual(['has_image:NO', 'video_id:YES', 'video_url:YES']);
      await tx.unsafe(DOWN);
      expect(await cols(tx)).toEqual(['video_id:NO', 'video_url:NO']);
    });
  });

  it('the down migration refuses while a review has no video', async () => {
    await rolledBack(async (tx) => {
      await tx.unsafe(UP);
      const [org] = await tx`INSERT INTO organizations (name) VALUES ('m0194_org') RETURNING id`;
      const [user] = await tx`INSERT INTO users (username, first_name, last_name, full_name, birth_date) VALUES ('m0194_user', 'A', 'B', 'A B', '2008-01-01') RETURNING id`;
      await tx`INSERT INTO athlete_form_reviews (athlete_id, organization_id, title, media_release_confirmed, reviewed_on, has_image)
        VALUES (${user.id}, ${org.id}, 'image only', true, '2026-11-01', true)`;
      await expect(tx.unsafe(DOWN)).rejects.toThrow(/no video/);
    });
  });
});
