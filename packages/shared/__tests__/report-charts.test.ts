import { describe, it, expect } from 'vitest';
import { isGroupComparisonOn, resolveChartSelection, resolveTeamChartSelection, resolveRunDetail, runLevel, withRunLevel, DEFAULT_CHART_SELECTION } from '../report-charts';

describe('resolveChartSelection', () => {
  it('uses explicit charts config when present (missing keys -> false)', () => {
    expect(resolveChartSelection({ charts: { radar: true, distribution: true } })).toEqual({
      radar: true, benchmarkStanding: false, trends: false, distribution: true, fvProfile: false, sprintRuns: false, flyRuns: false,
    });
  });

  it('back-compat: absent charts -> radar+benchmark on, trends from showTrends, distribution off', () => {
    expect(resolveChartSelection({ showTrends: true })).toEqual({
      radar: true, benchmarkStanding: true, trends: true, distribution: false, fvProfile: false, sprintRuns: false, flyRuns: false,
    });
    expect(resolveChartSelection({})).toEqual({
      radar: true, benchmarkStanding: true, trends: false, distribution: false, fvProfile: false, sprintRuns: false, flyRuns: false,
    });
  });

  it('explicit charts overrides legacy showTrends', () => {
    expect(resolveChartSelection({ showTrends: true, charts: { trends: false } }).trends).toBe(false);
  });

  it('treats a present-but-empty charts object as all-off (explicit selection)', () => {
    expect(resolveChartSelection({ charts: {} })).toEqual({
      radar: false, benchmarkStanding: false, trends: false, distribution: false, fvProfile: false, sprintRuns: false, flyRuns: false,
    });
  });

  it('resolves an explicitly selected fvProfile to true', () => {
    expect(resolveChartSelection({ charts: { fvProfile: true } }).fvProfile).toBe(true);
  });

  it('defaults fvProfile on for new reports (DEFAULT_CHART_SELECTION)', () => {
    expect(DEFAULT_CHART_SELECTION.fvProfile).toBe(true);
  });

  it('resolves an explicitly selected sprintRuns to true, defaults it on for new reports, off for legacy', () => {
    expect(resolveChartSelection({ charts: { sprintRuns: true } }).sprintRuns).toBe(true);
    expect(DEFAULT_CHART_SELECTION.sprintRuns).toBe(true);
    expect(resolveChartSelection({}).sprintRuns).toBe(false);
  });

  it('resolves flyRuns separately from sprintRuns; absent is off for new defaults, explicit charts and legacy reports', () => {
    expect(resolveChartSelection({ charts: { flyRuns: true } })).toMatchObject({ flyRuns: true, sprintRuns: false });
    expect(resolveChartSelection({ charts: { sprintRuns: true } }).flyRuns).toBe(false);
    expect(DEFAULT_CHART_SELECTION.flyRuns).toBe(false);
    expect(resolveChartSelection({}).flyRuns).toBe(false);
    expect(resolveChartSelection({ groupComparison: false, charts: { flyRuns: true } }).flyRuns).toBe(true);
  });

  it('keeps sprintRuns on when group comparison is off (not a comparison chart)', () => {
    expect(resolveChartSelection({ groupComparison: false, charts: { sprintRuns: true } }).sprintRuns).toBe(true);
  });
});

describe('resolveTeamChartSelection', () => {
  it('uses explicit charts config when present (missing keys -> false)', () => {
    expect(resolveTeamChartSelection({ charts: { boxSwarm: true } })).toEqual({
      benchmarkStanding: false,
      trends: false,
      boxSwarm: true,
      leaderboard: false,
      tierDistribution: false,
    });
  });

  it('respects explicit false overrides', () => {
    expect(resolveTeamChartSelection({
      charts: {
        benchmarkStanding: true, trends: true,
        boxSwarm: false, leaderboard: true, tierDistribution: false,
      },
    })).toEqual({
      benchmarkStanding: true, trends: true,
      boxSwarm: false, leaderboard: true, tierDistribution: false,
    });
  });

  it('treats a present-but-empty charts object as all-off (explicit selection)', () => {
    expect(resolveTeamChartSelection({ charts: {} })).toEqual({
      benchmarkStanding: false, trends: false,
      boxSwarm: false, leaderboard: false, tierDistribution: false,
    });
  });

  // Critical back-compat case: every pre-existing team report has no `charts`
  // field. If this resolver reused resolveChartSelection's legacy defaults
  // (radar+benchmarkStanding on), those reports would suddenly sprout charts
  // they never had. Legacy team configs must resolve to ALL FALSE.
  it('legacy config with no charts field resolves to ALL FALSE (not the individual defaults)', () => {
    expect(resolveTeamChartSelection({})).toEqual({
      benchmarkStanding: false, trends: false,
      boxSwarm: false, leaderboard: false, tierDistribution: false,
    });
    expect(resolveTeamChartSelection(undefined)).toEqual({
      benchmarkStanding: false, trends: false,
      boxSwarm: false, leaderboard: false, tierDistribution: false,
    });
    expect(resolveTeamChartSelection(null)).toEqual({
      benchmarkStanding: false, trends: false,
      boxSwarm: false, leaderboard: false, tierDistribution: false,
    });
  });
});

describe('isGroupComparisonOn', () => {
  it('missing key (legacy/API reports) compares; only an explicit false turns it off', () => {
    expect(isGroupComparisonOn(undefined)).toBe(true);
    expect(isGroupComparisonOn({})).toBe(true);
    expect(isGroupComparisonOn({ groupComparison: true })).toBe(true);
    expect(isGroupComparisonOn({ groupComparison: false })).toBe(false);
  });

  it('resolveChartSelection forces radar + distribution off when comparison is off', () => {
    expect(resolveChartSelection({ groupComparison: false, charts: { radar: true, distribution: true, trends: true } })).toEqual({
      radar: false, benchmarkStanding: false, trends: true, distribution: false, fvProfile: false, sprintRuns: false, flyRuns: false,
    });
    expect(resolveChartSelection({ groupComparison: false })).toMatchObject({ radar: false, distribution: false, benchmarkStanding: true });
  });
});

describe('resolveRunDetail', () => {
  it('legacy reports (no charts object) have both run sections off', () => {
    expect(resolveRunDetail({})).toEqual({ sprintRuns: 'off', flyRuns: 'off' });
    expect(resolveRunDetail(null)).toEqual({ sprintRuns: 'off', flyRuns: 'off' });
    expect(resolveRunDetail({ showTrends: true })).toEqual({ sprintRuns: 'off', flyRuns: 'off' });
  });

  it('booleans without a level keep today\'s view: sprint every run, fly summary', () => {
    expect(resolveRunDetail({ charts: { sprintRuns: true, flyRuns: true } })).toEqual({ sprintRuns: 'full', flyRuns: 'summary' });
    expect(resolveRunDetail({ charts: {} })).toEqual({ sprintRuns: 'off', flyRuns: 'off' });
  });

  it('uses an explicit level when the section is on', () => {
    expect(resolveRunDetail({ charts: { sprintRuns: true, sprintRunsDetail: 'summary', flyRuns: true, flyRunsDetail: 'full' } }))
      .toEqual({ sprintRuns: 'summary', flyRuns: 'full' });
  });

  it('a section that is off stays off whatever stale level it carries', () => {
    expect(resolveRunDetail({ charts: { sprintRuns: false, sprintRunsDetail: 'full', flyRunsDetail: 'summary' } }))
      .toEqual({ sprintRuns: 'off', flyRuns: 'off' });
  });

  it('ignores group comparison (not a comparison section)', () => {
    expect(resolveRunDetail({ groupComparison: false, charts: { sprintRuns: true, sprintRunsDetail: 'summary' } }).sprintRuns).toBe('summary');
  });
});

describe('runLevel / withRunLevel', () => {
  it('reads the level of one section from a charts object', () => {
    expect(runLevel({ sprintRuns: true }, 'sprintRuns')).toBe('full');
    expect(runLevel({ flyRuns: true }, 'flyRuns')).toBe('summary');
    expect(runLevel({ sprintRuns: false, sprintRunsDetail: 'summary' }, 'sprintRuns')).toBe('off');
    expect(runLevel({ sprintRuns: true, sprintRunsDetail: 'summary' }, 'sprintRuns')).toBe('summary');
  });

  it('maps a level to the boolean and the level key; off drops the level key', () => {
    const charts = { ...DEFAULT_CHART_SELECTION, sprintRunsDetail: 'summary' as const };
    expect(withRunLevel(charts, 'sprintRuns', 'full')).toEqual({ ...DEFAULT_CHART_SELECTION, sprintRuns: true, sprintRunsDetail: 'full' });
    expect(withRunLevel(charts, 'flyRuns', 'summary')).toEqual({ ...charts, flyRuns: true, flyRunsDetail: 'summary' });
    const off = withRunLevel(charts, 'sprintRuns', 'off');
    expect(off).toEqual({ ...DEFAULT_CHART_SELECTION, sprintRuns: false });
    expect('sprintRunsDetail' in off).toBe(false);
  });
});
