/**
 * Migration 0190: FLY20_TIME (a DashR "Flying 20": 20 yd timed after a 20 yd run-in).
 * Live checks run in a rolled-back transaction and only on a disposable test DB.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const UP = read('0190_add_fly20_time.sql');
const DOWN = read('0190_add_fly20_time_down.sql');
const CODE = 'FLY20_TIME';

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe('Migration 0190: FLY20_TIME', () => {
  it('has static guards: upsert, org enablement, down guard', () => {
    expect(UP).toContain(`'${CODE}'`);
    expect(UP).toMatch(/ON CONFLICT \(code\) DO UPDATE/);
    expect(UP).toMatch(/INSERT INTO organization_metrics/);
    expect(DOWN).toMatch(/RAISE EXCEPTION/);
    for (const t of ['measurements', 'goals', 'report_benchmarks', 'event_metrics', 'custom_benchmarks', 'site_benchmarks']) {
      expect(DOWN).toContain(t);
    }
  });

  it('down forgets the manual_migrations tracking row', () => {
    expect(DOWN).toMatch(/to_regclass\('manual_migrations'\) IS NOT NULL/);
    expect(DOWN).toMatch(/DELETE FROM manual_migrations WHERE migration_name = '0190_add_fly20_time'/);
  });

  it('never touches FLY10_TIME or its benchmarks', () => {
    expect(UP).not.toMatch(/UPDATE site_metrics/);
    expect(UP).not.toMatch(/site_benchmarks/);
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

    // Back to the pre-0190 state inside the (rolled-back) transaction
    const resetToPre = async (tx: any) => {
      await tx`DELETE FROM measurements WHERE metric = ${CODE}`;
      await tx`DELETE FROM goals WHERE metric = ${CODE}`;
      await tx`DELETE FROM report_benchmarks WHERE metric_code = ${CODE}`;
      await tx`DELETE FROM event_metrics WHERE metric_code = ${CODE}`;
      await tx`DELETE FROM custom_benchmarks WHERE metric_code = ${CODE}`;
      await tx`DELETE FROM site_benchmarks WHERE metric_code = ${CODE}`;
      await tx.unsafe(DOWN);
    };

    // The CI database has no seeded metrics: make sure FLY10_TIME exists to copy from
    const ensureFly10 = async (tx: any) => {
      await tx`INSERT INTO site_metrics (code, label, category, unit, metric_type, decimal_precision)
               VALUES ('FLY10_TIME', '10-Yard Fly, 20 yd run-in', 'speed', 's', 'lower_is_better', 3)
               ON CONFLICT (code) DO NOTHING`;
    };

    it('adds FLY20_TIME copying FLY10_TIME shared fields with its own range and run-in text; idempotent', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureFly10(tx);
        const [before] = await tx`SELECT * FROM site_metrics WHERE code = 'FLY10_TIME'`;
        await tx.unsafe(UP);
        await tx.unsafe(UP);
        const [r] = await tx`SELECT * FROM site_metrics WHERE code = ${CODE}`;
        expect(r.label).toBe('20-Yard Fly, 20 yd run-in');
        expect(r.category).toBe(before.category);
        expect(r.unit).toBe('s');
        expect(r.metric_type).toBe('lower_is_better');
        expect(r.decimal_precision).toBe(before.decimal_precision);
        expect(Number(r.validation_min)).toBe(1.6);
        expect(Number(r.validation_max)).toBe(6);
        expect(r.is_active).toBe(true);
        expect([r.short_description, r.what_it_measures, r.why_it_matters].join(' ')).toMatch(/20-yard run-in/);
        const [after] = await tx`SELECT * FROM site_metrics WHERE code = 'FLY10_TIME'`;
        expect(after).toEqual(before);
      });
    });

    it('enables FLY20_TIME only for orgs that have FLY10_TIME enabled', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureFly10(tx);
        await tx`INSERT INTO organizations (id, name) VALUES ('org-0190-on', 'on'), ('org-0190-off', 'off'), ('org-0190-dis', 'dis')`;
        await tx`INSERT INTO organization_metrics (organization_id, metric_code, is_enabled) VALUES
          ('org-0190-on', 'FLY10_TIME', true), ('org-0190-dis', 'FLY10_TIME', false)`;
        await tx.unsafe(UP);
        const on = await tx`SELECT is_enabled FROM organization_metrics WHERE organization_id = 'org-0190-on' AND metric_code = ${CODE}`;
        expect(on).toEqual([{ is_enabled: true }]);
        for (const org of ['org-0190-off', 'org-0190-dis']) {
          expect(await tx`SELECT 1 FROM organization_metrics WHERE organization_id = ${org} AND metric_code = ${CODE}`).toHaveLength(0);
        }
      });
    });

    it('down removes the code and its org rows; up/down/up round-trips', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureFly10(tx);
        await tx`INSERT INTO organizations (id, name) VALUES ('org-0190-rt', 'rt')`;
        await tx`INSERT INTO organization_metrics (organization_id, metric_code) VALUES ('org-0190-rt', 'FLY10_TIME')`;
        await tx.unsafe(UP);
        await tx.unsafe(DOWN);
        expect(await tx`SELECT 1 FROM site_metrics WHERE code = ${CODE}`).toHaveLength(0);
        expect(await tx`SELECT 1 FROM organization_metrics WHERE metric_code = ${CODE}`).toHaveLength(0);
        await tx.unsafe(UP);
        expect(await tx`SELECT 1 FROM site_metrics WHERE code = ${CODE}`).toHaveLength(1);
      });
    });

    it('down refuses when a measurement references FLY20_TIME, reporting the count', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureFly10(tx);
        await tx.unsafe(UP);
        await tx`INSERT INTO measurements (user_id, submitted_by, date, age, metric, value, units)
                 VALUES ('u-0190', 'c-0190', '2026-12-03', 17, ${CODE}, '2.2', 's')`;
        await tx.unsafe('SAVEPOINT g');
        await expect(tx.unsafe(DOWN)).rejects.toThrow(/refused.*1 measurements/s);
        await tx.unsafe('ROLLBACK TO SAVEPOINT g');
      });
    });
  });
});
