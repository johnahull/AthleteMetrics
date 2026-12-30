import { describe, it, expect } from 'vitest';
import { insertReportSchema, updateReportSchema } from '../schema';

/**
 * Regression coverage for a bug caught in code review: insertReportSchema /
 * updateReportSchema's config.charts sub-schema only declared the 4
 * individual-report keys. Zod's default "strip" behavior silently dropped
 * the 3 team-native keys (leaderboard, tierDistribution, boxSwarm) from
 * every team report submitted through POST/PUT /api/reports, even though
 * the wizard and resolveTeamChartSelection both expect them to round-trip.
 * The DB-level integration tests don't catch this because they insert rows
 * directly, bypassing schema validation entirely — this test parses through
 * the actual schema, the way the API route does.
 */
describe('insertReportSchema / updateReportSchema — config.charts', () => {
  const teamChartsPayload = {
    radar: true,
    benchmarkStanding: false,
    trends: true,
    boxSwarm: true,
    leaderboard: false,
    tierDistribution: true,
  };

  it('insertReportSchema retains all team-native chart keys (no silent stripping)', () => {
    const result = insertReportSchema.parse({
      organizationId: 'org-1',
      name: 'Team Report',
      reportType: 'team',
      config: {
        timeframe: { type: 'preset', preset: 'season' },
        metrics: ['VERTICAL_JUMP'],
        charts: teamChartsPayload,
      },
    });

    expect(result.config.charts).toEqual(teamChartsPayload);
  });

  it('updateReportSchema retains all team-native chart keys (no silent stripping)', () => {
    const result = updateReportSchema.parse({
      config: {
        charts: teamChartsPayload,
      },
    });

    expect(result.config?.charts).toEqual(teamChartsPayload);
  });

  it('updateReportSchema drops organizationId (a report cannot move organizations)', () => {
    expect(updateReportSchema.parse({ name: 'x', organizationId: 'org-2' })).not.toHaveProperty('organizationId');
  });

  // Same stripping failure mode as above, for the individual-report fvProfile key.
  it('insertReportSchema retains charts.fvProfile (no silent stripping)', () => {
    const result = insertReportSchema.parse({
      organizationId: 'org-1',
      name: 'Individual Report',
      reportType: 'individual',
      config: {
        timeframe: { type: 'preset', preset: 'season' },
        metrics: ['VERTICAL_JUMP'],
        charts: { radar: true, fvProfile: true },
      },
    });

    expect(result.config.charts).toEqual({ radar: true, fvProfile: true });
  });

  it('updateReportSchema retains charts.fvProfile (no silent stripping)', () => {
    const result = updateReportSchema.parse({
      config: { charts: { fvProfile: false } },
    });

    expect(result.config?.charts).toEqual({ fvProfile: false });
  });

  it('insert and update schemas retain charts.sprintRuns (no silent stripping)', () => {
    const inserted = insertReportSchema.parse({
      organizationId: 'org-1',
      name: 'Individual Report',
      reportType: 'individual',
      config: {
        timeframe: { type: 'preset', preset: 'season' },
        metrics: ['DASH_40YD'],
        charts: { sprintRuns: true },
      },
    });
    expect(inserted.config.charts).toEqual({ sprintRuns: true });

    const updated = updateReportSchema.parse({ config: { charts: { sprintRuns: false } } });
    expect(updated.config?.charts).toEqual({ sprintRuns: false });
  });
});

describe('insertReportSchema / updateReportSchema — config.charts.flyRuns', () => {
  it('insert and update schemas retain charts.flyRuns (no silent stripping)', () => {
    const inserted = insertReportSchema.parse({
      organizationId: 'org-1',
      name: 'Individual Report',
      reportType: 'individual',
      config: {
        timeframe: { type: 'preset', preset: 'season' },
        metrics: ['FLY10_TIME'],
        charts: { flyRuns: true },
      },
    });
    expect(inserted.config.charts).toEqual({ flyRuns: true });

    const updated = updateReportSchema.parse({ config: { charts: { flyRuns: false } } });
    expect(updated.config?.charts).toEqual({ flyRuns: false });
  });
});

describe('insertReportSchema / updateReportSchema — config.groupComparison', () => {
  const base = { organizationId: 'org-1', name: 'R', reportType: 'individual' as const };
  const timeframe = { type: 'preset' as const, preset: 'season' as const };

  it('insertReportSchema keeps groupComparison: false', () => {
    const result = insertReportSchema.parse({
      ...base,
      config: { timeframe, metrics: ['VERTICAL_JUMP'], groupComparison: false },
    });
    expect(result.config.groupComparison).toBe(false);
  });

  it('updateReportSchema keeps groupComparison', () => {
    expect(updateReportSchema.parse({ config: { groupComparison: false } }).config?.groupComparison).toBe(false);
  });

  it('rejects a non-boolean groupComparison', () => {
    expect(() => insertReportSchema.parse({
      ...base,
      config: { timeframe, metrics: ['VERTICAL_JUMP'], groupComparison: 'no' },
    })).toThrow();
  });
});

describe('insertReportSchema / updateReportSchema — run level keys', () => {
  const insert = (charts: object) => insertReportSchema.safeParse({
    organizationId: 'org-1',
    name: 'Individual Report',
    reportType: 'individual',
    config: { timeframe: { type: 'preset', preset: 'year' }, metrics: ['DASH_40YD'], charts },
  });

  it('retains sprintRunsDetail and flyRunsDetail (no silent stripping)', () => {
    const charts = { sprintRuns: true, sprintRunsDetail: 'summary', flyRuns: true, flyRunsDetail: 'full' };
    const inserted = insert(charts);
    expect(inserted.success && inserted.data.config.charts).toEqual(charts);
    expect(updateReportSchema.parse({ config: { charts } }).config?.charts).toEqual(charts);
  });

  it('rejects a level that is not summary or full', () => {
    expect(insert({ sprintRuns: true, sprintRunsDetail: 'off' }).success).toBe(false);
    expect(updateReportSchema.safeParse({ config: { charts: { flyRunsDetail: 'every' } } }).success).toBe(false);
  });
});
