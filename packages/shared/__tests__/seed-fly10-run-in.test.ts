import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { FLY10_RUN_IN_YD } from '../fly-run-in';

const root = path.resolve(__dirname, '../../..');
const seed = fs.readFileSync(path.join(root, 'scripts/seed-default-metrics.ts'), 'utf-8');
const migration = fs.readFileSync(path.join(root, 'migrations/0150_add_fly10_run_in_variants.sql'), 'utf-8');

describe('scripts/seed-default-metrics.ts seeds the FLY10 run-in variants consistently with migration 0150', () => {
  const variants = Object.entries(FLY10_RUN_IN_YD).filter(([code]) => code !== 'FLY10_TIME');

  it.each(variants)('%s (%i yd) is seeded with the migration label and description', (code, yd) => {
    const label = `10-Yard Fly, ${yd} yd run-in`;
    expect(migration).toContain(`'${code}'`);
    expect(migration).toContain(`'${label}'`);
    const block = seed.slice(seed.indexOf(`code: '${code}'`));
    expect(seed).toContain(`code: '${code}'`);
    expect(block.slice(0, 700)).toContain(`label: '${label}'`);
    expect(block.slice(0, 700)).toContain(`after a ${yd}-yard run-in`);
    expect(block.slice(0, 700)).toContain("metricType: 'lower_is_better'");
  });

  it('seeds the FLY10_TIME label the migration sets', () => {
    expect(seed).toContain("label: '10-Yard Fly, 20 yd run-in'");
  });
});

describe('scripts/seed-default-metrics.ts seeds FLY20_TIME consistently with migration 0190', () => {
  const migration0190 = fs.readFileSync(path.join(root, 'migrations/0190_add_fly20_time.sql'), 'utf-8');
  it('uses the migration label and description', () => {
    const block = seed.slice(seed.indexOf("code: 'FLY20_TIME'")).slice(0, 700);
    expect(seed).toContain("code: 'FLY20_TIME'");
    expect(migration0190).toContain("'20-Yard Fly, 20 yd run-in'");
    expect(block).toContain("label: '20-Yard Fly, 20 yd run-in'");
    expect(block).toContain("metricType: 'lower_is_better'");
    expect(migration0190).toContain(block.match(/description: '([^']+)'/)![1]);
  });
});

describe('scripts/seed-default-metrics.ts seeds DASH_50YD, DASH_60YD and TOP_SPEED_MPH consistently with migration 0191', () => {
  const migration0191 = fs.readFileSync(path.join(root, 'migrations/0191_add_dash_50_60yd.sql'), 'utf-8');
  it.each([
    ['DASH_50YD', '50-Yard Dash', 'lower_is_better'],
    ['DASH_60YD', '60-Yard Dash', 'lower_is_better'],
    ['TOP_SPEED_MPH', 'Top Speed (MPH)', 'higher_is_better'],
  ])('%s is seeded with its label and direction', (code, label, metricType) => {
    expect(seed).toContain(`code: '${code}'`);
    const block = seed.slice(seed.indexOf(`code: '${code}'`)).slice(0, 700);
    expect(migration0191).toContain(`'${code}'`);
    expect(block).toContain(`label: '${label}'`);
    expect(block).toContain(`metricType: '${metricType}'`);
  });
  it('seeds TOP_SPEED_MPH in mph', () => {
    expect(seed.slice(seed.indexOf("code: 'TOP_SPEED_MPH'")).slice(0, 700)).toContain("unit: 'mph'");
  });
});
