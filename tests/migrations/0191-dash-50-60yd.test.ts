/**
 * Migration 0191: DASH_50YD and DASH_60YD (DashR 60 yd dash with a 50 yd gate), and TOP_SPEED_MPH set up for the
 * top speed derived from dash gates. Live checks run in a rolled-back transaction and only on a disposable test DB.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const UP = read('0191_add_dash_50_60yd.sql');
const DOWN = read('0191_add_dash_50_60yd_down.sql');
const DASHES = ['DASH_50YD', 'DASH_60YD'];

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe('Migration 0191: DASH_50YD, DASH_60YD, TOP_SPEED_MPH', () => {
  it('has static guards: upsert, org enablement, down guard', () => {
    for (const code of [...DASHES, 'TOP_SPEED_MPH']) expect(UP).toContain(`'${code}'`);
    expect(UP).toMatch(/ON CONFLICT \(code\) DO UPDATE/);
    expect(UP).toMatch(/INSERT INTO organization_metrics/);
    expect(DOWN).toMatch(/RAISE EXCEPTION/);
    for (const t of ['measurements', 'goals', 'report_benchmarks', 'event_metrics', 'custom_benchmarks', 'site_benchmarks']) {
      expect(DOWN).toContain(t);
    }
  });

  it('down forgets the manual_migrations tracking row and never deletes TOP_SPEED_MPH', () => {
    expect(DOWN).toMatch(/to_regclass\('manual_migrations'\) IS NOT NULL/);
    expect(DOWN).toMatch(/DELETE FROM manual_migrations WHERE migration_name = '0191_add_dash_50_60yd'/);
    expect(DOWN).not.toMatch(/DELETE FROM site_metrics WHERE code[^;]*TOP_SPEED_MPH/);
  });

  it('never touches DASH_40YD or any benchmark', () => {
    expect(UP).not.toMatch(/site_benchmarks/);
    expect(UP).not.toMatch(/UPDATE site_metrics/);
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

    // Back to the pre-0191 state inside the (rolled-back) transaction
    const resetToPre = async (tx: any) => {
      await tx`DELETE FROM measurements WHERE metric IN ${tx(DASHES)}`;
      await tx`DELETE FROM goals WHERE metric IN ${tx(DASHES)}`;
      await tx`DELETE FROM report_benchmarks WHERE metric_code IN ${tx(DASHES)}`;
      await tx`DELETE FROM event_metrics WHERE metric_code IN ${tx(DASHES)}`;
      await tx`DELETE FROM custom_benchmarks WHERE metric_code IN ${tx(DASHES)}`;
      await tx`DELETE FROM site_benchmarks WHERE metric_code IN ${tx(DASHES)}`;
      await tx.unsafe(DOWN);
    };

    // The CI database may lack DASH_40YD: make sure it exists to copy from
    const ensureDash40 = async (tx: any) => {
      await tx`INSERT INTO site_metrics (code, label, category, unit, metric_type, decimal_precision)
               VALUES ('DASH_40YD', '40-Yard Dash', 'speed', 's', 'lower_is_better', 3)
               ON CONFLICT (code) DO NOTHING`;
    };

    it('adds both dashes copying DASH_40YD shared fields with their own label and range; idempotent', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureDash40(tx);
        const [before] = await tx`SELECT * FROM site_metrics WHERE code = 'DASH_40YD'`;
        await tx.unsafe(UP);
        await tx.unsafe(UP);
        for (const [code, yd] of [['DASH_50YD', 50], ['DASH_60YD', 60]] as const) {
          const [r] = await tx`SELECT * FROM site_metrics WHERE code = ${code}`;
          expect(r.label).toBe(`${yd}-Yard Dash`);
          expect(r.category).toBe(before.category);
          expect(r.unit).toBe('s');
          expect(r.metric_type).toBe('lower_is_better');
          expect(r.decimal_precision).toBe(before.decimal_precision);
          expect(Number(r.validation_min)).toBeGreaterThan(0);
          expect(Number(r.validation_max)).toBeGreaterThan(Number(r.validation_min));
          expect(r.is_active).toBe(true);
          expect(r.description).toContain(`${yd} yards`);
        }
        const [after] = await tx`SELECT * FROM site_metrics WHERE code = 'DASH_40YD'`;
        expect(after).toEqual(before);
      });
    });

    it('adds TOP_SPEED_MPH (mph, higher is better) when missing, and keeps an existing row', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureDash40(tx);
        await tx`DELETE FROM site_metrics WHERE code = 'TOP_SPEED_MPH'`;
        await tx.unsafe(UP);
        const [r] = await tx`SELECT * FROM site_metrics WHERE code = 'TOP_SPEED_MPH'`;
        expect(r.unit).toBe('mph');
        expect(r.metric_type).toBe('higher_is_better');
        expect(r.description).toMatch(/fastest 10 yards/);
        await tx`UPDATE site_metrics SET label = 'Custom top speed', description = 'Admin text' WHERE code = 'TOP_SPEED_MPH'`;
        await tx.unsafe(UP);
        const [kept] = await tx`SELECT label, description FROM site_metrics WHERE code = 'TOP_SPEED_MPH'`;
        expect(kept).toEqual({ label: 'Custom top speed', description: 'Admin text' });
      });
    });

    it('enables the dashes and TOP_SPEED_MPH only for orgs that have DASH_40YD enabled', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureDash40(tx);
        await tx`INSERT INTO organizations (id, name) VALUES ('org-0191-on', 'on'), ('org-0191-off', 'off'), ('org-0191-dis', 'dis')`;
        await tx`INSERT INTO organization_metrics (organization_id, metric_code, is_enabled) VALUES
          ('org-0191-on', 'DASH_40YD', true), ('org-0191-dis', 'DASH_40YD', false)`;
        await tx.unsafe(UP);
        for (const code of [...DASHES, 'TOP_SPEED_MPH']) {
          const on = await tx`SELECT is_enabled FROM organization_metrics WHERE organization_id = 'org-0191-on' AND metric_code = ${code}`;
          expect(on).toEqual([{ is_enabled: true }]);
          for (const org of ['org-0191-off', 'org-0191-dis']) {
            expect(await tx`SELECT 1 FROM organization_metrics WHERE organization_id = ${org} AND metric_code = ${code}`).toHaveLength(0);
          }
        }
      });
    });

    it('down removes the dashes and their org rows, keeps TOP_SPEED_MPH; up/down/up round-trips', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureDash40(tx);
        await tx`INSERT INTO organizations (id, name) VALUES ('org-0191-rt', 'rt')`;
        await tx`INSERT INTO organization_metrics (organization_id, metric_code) VALUES ('org-0191-rt', 'DASH_40YD')`;
        await tx.unsafe(UP);
        await tx.unsafe(DOWN);
        expect(await tx`SELECT 1 FROM site_metrics WHERE code IN ${tx(DASHES)}`).toHaveLength(0);
        expect(await tx`SELECT 1 FROM organization_metrics WHERE metric_code IN ${tx(DASHES)}`).toHaveLength(0);
        expect(await tx`SELECT 1 FROM site_metrics WHERE code = 'TOP_SPEED_MPH'`).toHaveLength(1);
        await tx.unsafe(UP);
        expect(await tx`SELECT 1 FROM site_metrics WHERE code IN ${tx(DASHES)}`).toHaveLength(2);
      });
    });

    it('down refuses when a measurement references DASH_60YD, reporting the count', async () => {
      await rollbackable(async (tx) => {
        await resetToPre(tx);
        await ensureDash40(tx);
        await tx.unsafe(UP);
        await tx`INSERT INTO measurements (user_id, submitted_by, date, age, metric, value, units)
                 VALUES ('u-0191', 'c-0191', '2026-12-03', 17, 'DASH_60YD', '7.2', 's')`;
        await tx.unsafe('SAVEPOINT g');
        await expect(tx.unsafe(DOWN)).rejects.toThrow(/refused.*1 measurements/s);
        await tx.unsafe('ROLLBACK TO SAVEPOINT g');
      });
    });
  });
});
