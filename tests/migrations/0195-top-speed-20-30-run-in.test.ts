/**
 * Migration 0195: TOP_SPEED_MPH takes the fastest of FLY10_TIME and FLY10_TIME_RI30. Live checks run in a rolled-back
 * transaction and only on a disposable test DB.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const UP = read('0195_top_speed_20_30_run_in.sql');
const DOWN = read('0195_top_speed_20_30_run_in_down.sql');
const PROD_FORMULA = '10/fly10_time*2.045';
const STOCK_0192 =
  'Top running speed reached during a sprint, in miles per hour. From timing gates it is worked out from the fastest 10 yards of a dash and reads about 1-3% below a GPS or radar peak.';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe('Migration 0195: TOP_SPEED_MPH from 20 and 30 yd run-in flies', () => {
  it('has static guards: only the production formula row, no deletes, down forgets the tracking row', () => {
    expect(UP).toMatch(/WHERE code = 'TOP_SPEED_MPH'\s+AND is_derived = true\s+AND formula = '10\/fly10_time\*2\.045'/);
    expect(UP).not.toMatch(/DELETE|DROP/i);
    expect(DOWN).toMatch(/DELETE FROM manual_migrations WHERE migration_name = '0195_top_speed_20_30_run_in'/);
  });

  describe.skipIf(!isDisposableTestDb)('against a disposable DB (rolled back)', () => {
    let sql: ReturnType<typeof postgres>;
    beforeAll(() => {
      sql = postgres(dbUrl, { max: 1 });
    });
    afterAll(async () => {
      if (sql) await sql.end();
    });

    const rollbackable = async (fn: (tx: any) => Promise<void>) => {
      const ROLLBACK = new Error('rollback');
      try {
        await sql.begin(async (tx) => {
          await fn(tx);
          throw ROLLBACK;
        });
      } catch (e) {
        if (e !== ROLLBACK) throw e;
      }
    };
    const row = async (tx: any) =>
      (await tx`SELECT dependent_metrics, calculation_config, description, formula FROM site_metrics WHERE code = 'TOP_SPEED_MPH'`)[0];
    // The production row before 0195
    const asProduction = async (tx: any) => {
      await tx`INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision)
               VALUES ('TOP_SPEED_MPH', 'Top Speed (MPH)', 'speed', 'mph', 'higher_is_better', true, true, 0, 2) ON CONFLICT (code) DO NOTHING`;
      await tx`UPDATE site_metrics SET is_derived = true, formula = ${PROD_FORMULA}, dependent_metrics = ARRAY['fly10_time'],
               calculation_config = ${tx.json({ dateMatchStrategy: 'same_date', maxDateDifference: 7, missingSourceBehavior: 'skip' })},
               description = ${STOCK_0192} WHERE code = 'TOP_SPEED_MPH'`;
    };

    it('feeds both fly codes, keeps the other config, is idempotent, and down restores it', async () => {
      await rollbackable(async (tx) => {
        await asProduction(tx);
        await tx.unsafe(UP);
        let r = await row(tx);
        expect(r.dependent_metrics).toEqual(['FLY10_TIME', 'FLY10_TIME_RI30']);
        expect(r.calculation_config).toMatchObject({
          dateMatchStrategy: 'same_date', maxDateDifference: 7, missingSourceBehavior: 'skip',
          alternativeSources: { FLY10_TIME: ['FLY10_TIME_RI30'] },
        });
        expect(r.description).toContain('20 or 30 yard run-in');
        await tx.unsafe(UP);
        expect(await row(tx)).toEqual(r);
        await tx.unsafe(DOWN);
        r = await row(tx);
        expect(r.dependent_metrics).toEqual(['fly10_time']);
        expect(r.calculation_config).toEqual({ dateMatchStrategy: 'same_date', maxDateDifference: 7, missingSourceBehavior: 'skip' });
        expect(r.description).toBe(STOCK_0192);
      });
    });

    it('writes an explicit same_date when the stored config has none (the calculator needs it for alternativeSources)', async () => {
      await rollbackable(async (tx) => {
        await asProduction(tx);
        await tx`UPDATE site_metrics SET calculation_config = ${tx.json({ missingSourceBehavior: 'skip' })} WHERE code = 'TOP_SPEED_MPH'`;
        await tx.unsafe(UP);
        expect((await row(tx)).calculation_config).toEqual({
          dateMatchStrategy: 'same_date', missingSourceBehavior: 'skip', alternativeSources: { FLY10_TIME: ['FLY10_TIME_RI30'] },
        });
      });
    });

    it("leaves an admin's own formula and description alone", async () => {
      await rollbackable(async (tx) => {
        await asProduction(tx);
        await tx`UPDATE site_metrics SET formula = '20.45/fly10_time', description = 'My text' WHERE code = 'TOP_SPEED_MPH'`;
        await tx.unsafe(UP);
        const r = await row(tx);
        expect(r.dependent_metrics).toEqual(['fly10_time']);
        expect(r.calculation_config).not.toHaveProperty('alternativeSources');
        expect(r.description).toBe('My text');
      });
    });

    it('leaves a row alone whose date strategy is not plain same_date (the admin schema would reject alternativeSources)', async () => {
      await rollbackable(async (tx) => {
        await asProduction(tx);
        await tx`UPDATE site_metrics SET calculation_config = ${tx.json({ dateMatchStrategy: 'closest', maxDateDifference: 7, missingSourceBehavior: 'skip' })} WHERE code = 'TOP_SPEED_MPH'`;
        await tx.unsafe(UP);
        const r = await row(tx);
        expect(r.dependent_metrics).toEqual(['fly10_time']);
        expect(r.calculation_config).not.toHaveProperty('alternativeSources');
      });
    });

    it('does nothing on a database where TOP_SPEED_MPH is a plain metric (CI shape)', async () => {
      await rollbackable(async (tx) => {
        await asProduction(tx);
        await tx`UPDATE site_metrics SET is_derived = false, formula = NULL, dependent_metrics = NULL, calculation_config = NULL WHERE code = 'TOP_SPEED_MPH'`;
        await tx.unsafe(UP);
        const r = await row(tx);
        expect(r.dependent_metrics).toBeNull();
        expect(r.calculation_config).toBeNull();
      });
    });
  });
});
