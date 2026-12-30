import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import PublicReport from '../public-report';
import { usePublicReport } from '@/hooks/use-reports';

const { sectionProps } = vi.hoisted(() => ({ sectionProps: vi.fn((_name: string, _props: unknown) => null) }));
vi.mock('wouter', () => ({ useRoute: () => [true, { token: 'tok' }] }));
vi.mock('@/hooks/use-reports', () => ({ usePublicReport: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useContextualLabels', () => ({
  useContextualLabels: () => ({ athlete: 'Athlete', athletes: 'Athletes', team: 'Team', teams: 'Teams' }),
}));
vi.mock('@/lib/chartExport', () => ({ captureTrendCharts: vi.fn() }));
// Chart sections are heavy and irrelevant to ordering
vi.mock('@/components/reports/TrendSection', () => ({ TrendSection: () => null }));
vi.mock('@/components/reports/PercentileRadarSection', () => ({ PercentileRadarSection: (p: unknown) => sectionProps('PercentileRadarSection', p) }));
vi.mock('@/components/reports/DistributionSection', () => ({ DistributionSection: (p: unknown) => sectionProps('DistributionSection', p) }));
vi.mock('@/components/reports/FvProfileSection', () => ({ FvProfileSection: () => null }));
vi.mock('@/components/athlete/SprintRunsCard', () => ({ SprintRunsCard: (p: unknown) => sectionProps('SprintRunsCard', p) }));
vi.mock('@/components/athlete/FlyingRunsCard', () => ({ FlyingRunsCard: (p: unknown) => sectionProps('FlyingRunsCard', p) }));
vi.mock('@/components/charts/TierProgressChart', () => ({ TierProgressChart: () => null }));
vi.mock('@/components/charts/BenchmarkStandingBar', () => ({ BenchmarkStandingBar: () => null }));
vi.mock('@/components/reports/TeamTrendSection', () => ({ TeamTrendSection: () => null }));
vi.mock('@/components/reports/TeamBenchmarkStandingSection', () => ({ TeamBenchmarkStandingSection: () => null }));
vi.mock('@/components/reports/TeamBoxSwarmSection', () => ({ TeamBoxSwarmSection: () => null }));
vi.mock('@/components/reports/LeaderboardBarSection', () => ({ LeaderboardBarSection: (p: unknown) => sectionProps('LeaderboardBarSection', p) }));
vi.mock('@/components/reports/TierDistributionChartSection', () => ({ TierDistributionChartSection: () => null }));
vi.mock('@/components/reports/ReportMetricsGlossary', () => ({ ReportMetricsGlossary: () => null }));
vi.mock('@/components/reports/EvalReportView', () => ({ EvalReportBody: () => <div>eval body</div> }));

const INSIGHTS = 'Great block of work.\n\n- Keep landing soft';

const individual = {
  reportType: 'individual',
  generatedAt: '2026-11-01T10:00:00Z',
  reportConfig: { timeframe: { type: 'preset', preset: 'all_time' } },
  athlete: { userName: 'Ben Parada', age: 16, teams: ['Varsity'], measurements: { VERTICAL_JUMP: 19.13 }, percentiles: {}, benchmarkComparisons: {} },
  metricLabels: { VERTICAL_JUMP: 'Vertical Jump' },
  metricUnits: { VERTICAL_JUMP: 'in' },
};

const team = {
  reportType: 'team',
  generatedAt: '2026-11-01T10:00:00Z',
  reportConfig: { timeframe: { type: 'preset', preset: 'season' } },
  athleteCount: 3,
  teamStatistics: [
    { metric: 'VERTICAL_JUMP', units: 'in', average: 20, median: 20, min: 18, max: 22, standardDeviation: 1, topPerformer: { userName: 'Ben', value: 22 } },
  ],
  athleteRankings: [],
  metricLabels: { VERTICAL_JUMP: 'Vertical Jump' },
  metricUnits: { VERTICAL_JUMP: 'in' },
};

function show(snapshotData: Record<string, unknown>) {
  vi.mocked(usePublicReport).mockReturnValue({ data: { snapshotData }, isLoading: false, error: null } as any);
  return render(<PublicReport />);
}

/** True when `a` comes before `b` in the document. */
const before = (a: HTMLElement, b: HTMLElement) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => vi.clearAllMocks());

describe('public report: growth line', () => {
  const withNotes = (flag?: boolean) => ({
    ...individual,
    athlete: { ...individual.athlete, resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Building.' } }, resultNotesGrowthLine: flag },
  });
  it('shows the line once when flagged and a note is visible', () => {
    show(withNotes(true));
    expect(screen.getAllByTestId('growth-line')).toHaveLength(1);
  });
  it('shows nothing for an old snapshot without the flag', () => {
    show(withNotes(undefined));
    expect(screen.queryByTestId('growth-line')).not.toBeInTheDocument();
  });
});

describe('public report: coach notes on metrics without a status', () => {
  const withUnrated = (unrated: unknown) => ({ ...individual, athlete: { ...individual.athlete, resultNotes: {}, unratedNotes: { VERTICAL_JUMP: unrated }, resultNotesGrowthLine: true } });
  it('shows the note without a chip and counts it for the growth line', () => {
    show(withUnrated({ note: 'Coach words' }));
    expect(screen.getByText('Benchmarks and notes')).toBeInTheDocument();
    expect(screen.getByTestId('result-note-text')).toHaveTextContent('Coach words');
    expect(screen.queryByTestId('result-chip')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('growth-line')).toHaveLength(1);
  });
  it('shows a dash when the note is hidden', () => {
    show(withUnrated({ note: null, hidden: true }));
    expect(screen.queryByTestId('result-note')).not.toBeInTheDocument();
    expect(screen.getByText('-')).toBeInTheDocument();
  });
});

describe('public report: coaching insights', () => {
  it('individual: Athlete Information → Coaching Insights → Performance Summary', () => {
    show({ ...individual, coachingInsights: INSIGHTS, coachingInsightsGeneratedAt: '2026-11-02T12:00:00Z' });
    const info = screen.getByText('Athlete Information');
    const insights = screen.getByText('Coaching Insights');
    const perf = screen.getByText('Performance Summary');
    expect(before(info, insights)).toBe(true);
    expect(before(insights, perf)).toBe(true);
    expect(screen.getByText('Great block of work.')).toBeInTheDocument();
    expect(screen.getByText(/Written:\s*Nov [123], 2026/)).toBeInTheDocument();
  });

  it('team: Report Summary → Coaching Insights → Performance Snapshot', () => {
    show({ ...team, coachingInsights: INSIGHTS, coachingInsightsGeneratedAt: '2026-11-02T12:00:00Z' });
    const summary = screen.getByText('Report Summary');
    const insights = screen.getByText('Coaching Insights');
    const snapshot = screen.getByText('Performance Snapshot');
    expect(before(summary, insights)).toBe(true);
    expect(before(insights, snapshot)).toBe(true);
  });

  it('team Report Summary: athletes, period and metrics with units; no team names', () => {
    show(team);
    expect(screen.getByText('Testing Period')).toBeInTheDocument();
    expect(screen.getByText('Current Season')).toBeInTheDocument();
    expect(screen.getByText('3 athletes')).toBeInTheDocument();
    expect(screen.getByText('Vertical Jump (in)')).toBeInTheDocument();
    expect(screen.queryByText('Teams')).toBeNull();
  });

  it.each([['individual', individual], ['team', team]])('%s: no card when there are no insights', (_n, data) => {
    show(data);
    expect(screen.queryByText('Coaching Insights')).toBeNull();
  });

  it.each([['individual', individual], ['team', team]])('%s: never shows a model or AI wording', (_n, data) => {
    const { container } = show({ ...data, coachingInsights: INSIGHTS, coachingInsightsGeneratedAt: '2026-11-02T12:00:00Z' });
    expect(container.textContent).not.toMatch(/\bAI\b|claude|gemini|gpt/i);
  });

  it('eval snapshot is untouched: no insights card', () => {
    show({ reportType: 'eval', model: { athleteName: 'Ben' }, coachingInsights: INSIGHTS });
    expect(screen.getByText('eval body')).toBeInTheDocument();
    expect(screen.queryByText('Coaching Insights')).toBeNull();
  });
});

describe('public report: unranked metrics (issue #805)', () => {
  const propsOf = (name: string) =>
    sectionProps.mock.calls.filter(([n]) => n === name).map(([, p]) => p as { unrankedMetrics?: string[] });

  it('team: the leaderboard gets the snapshot unranked list', () => {
    show({ ...team, reportConfig: { ...team.reportConfig, charts: { leaderboard: true } }, unrankedMetrics: ['BODY_WEIGHT'] });
    expect(propsOf('LeaderboardBarSection').slice(-1)[0]?.unrankedMetrics).toEqual(['BODY_WEIGHT']);
  });

  it('individual: radar and distribution get the snapshot unranked list', () => {
    show({
      ...individual,
      reportConfig: { ...individual.reportConfig, charts: { radar: true, distribution: true } },
      athlete: { ...individual.athlete, measurements: { A: 1, B: 2, C: 3 }, percentiles: { A: 1, B: 2, C: 3 } },
      distributions: { A: { values: [1, 2], athleteValue: 1, direction: 'higher' } },
      unrankedMetrics: ['BODY_WEIGHT'],
    });
    expect(propsOf('PercentileRadarSection').slice(-1)[0]?.unrankedMetrics).toEqual(['BODY_WEIGHT']);
    expect(propsOf('DistributionSection').slice(-1)[0]?.unrankedMetrics).toEqual(['BODY_WEIGHT']);
  });
});

describe('public report: sprint runs', () => {
  const sprintProps = () =>
    sectionProps.mock.calls.filter(([n]) => n === 'SprintRunsCard').map(([, p]) => p as Record<string, unknown>);
  const dash = { metric: 'DASH_20YD', value: '3.30', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, notes: null, calculationMetadata: null };
  const withSprints = { ...individual, reportConfig: { ...individual.reportConfig, charts: { sprintRuns: true } }, sprintRunMeasurements: [dash] };

  it('keeps the best fly 10 cards for a snapshot without fly drill rows', () => {
    show(withSprints);
    expect(sprintProps().slice(-1)[0]).toMatchObject({ reportMode: true, showBestFlies: true });
  });

  it('drops them when the snapshot has fly drill rows', () => {
    show({ ...withSprints, flyRunMeasurements: [{ ...dash, metric: 'FLY10_TIME_RI10', value: '1.30', runId: null, source: 'manual' }] });
    expect(sprintProps().slice(-1)[0]).toMatchObject({ reportMode: true, showBestFlies: false });
  });

  it('keeps them when the only fly is a 10 m fly (no yard run-in tile)', () => {
    show({ ...withSprints, flyRunMeasurements: [{ ...dash, metric: 'FLY10M_TIME', value: '1.10', runId: null, source: 'manual' }] });
    expect(sprintProps().slice(-1)[0]).toMatchObject({ reportMode: true, showBestFlies: true });
  });

  it('keeps them when no fly drill row in the snapshot is usable', () => {
    show({ ...withSprints, flyRunMeasurements: [{ ...dash, metric: 'FLY10_TIME_RI10', value: '0', runId: null, source: 'manual' }] });
    expect(sprintProps().slice(-1)[0]).toMatchObject({ reportMode: true, showBestFlies: true });
  });

  it('passes the resolved level: Every run for a snapshot saved before levels, else the chosen one', () => {
    show(withSprints);
    expect(sprintProps().slice(-1)[0]).toMatchObject({ detail: 'full', cappedFrom: undefined });
    show({ ...withSprints, reportConfig: { ...withSprints.reportConfig, charts: { sprintRuns: true, sprintRunsDetail: 'summary' } } });
    expect(sprintProps().slice(-1)[0]).toMatchObject({ detail: 'summary' });
  });

  it('passes the oldest date kept when the snapshot was capped', () => {
    show({ ...withSprints, sprintRunsCapped: true, sprintRunsFrom: '2026-09-01' });
    expect(sprintProps().slice(-1)[0]).toMatchObject({ cappedFrom: '2026-09-01' });
  });

  it('sets showBestFlies to false whenever the snapshot has fly rows, device rows included', () => {
    show({ ...withSprints, flyRunMeasurements: [{ metric: 'FLY10_TIME', value: '1.02', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: 'b1', runId: 'r1', isSplit: false, source: 'device' }] });
    expect(sprintProps().slice(-1)[0]).toMatchObject({ reportMode: true, showBestFlies: false });
  });
});

describe('public report: flying runs', () => {
  const flyProps = () =>
    sectionProps.mock.calls.filter(([n]) => n === 'FlyingRunsCard').map(([, p]) => p as Record<string, unknown>);
  const fly = { metric: 'FLY10_TIME_RI10', value: '1.10', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: 'b1', runId: 'r1', isSplit: false, source: 'device' };

  beforeEach(() => sectionProps.mockClear());

  it('passes the fly rows in report mode when the report selected flying runs', () => {
    show({ ...individual, reportConfig: { ...individual.reportConfig, charts: { flyRuns: true } }, flyRunMeasurements: [fly] });
    expect(flyProps().slice(-1)[0]).toMatchObject({ reportMode: true, flyRows: [fly], cappedFrom: undefined });
    expect(flyProps().slice(-1)[0]).not.toHaveProperty('detail');
  });

  it('passes the oldest date kept when the fly rows were capped', () => {
    show({ ...individual, reportConfig: { ...individual.reportConfig, charts: { flyRuns: true } }, flyRunMeasurements: [fly], flyRunsCapped: true, flyRunsFrom: '2026-09-01' });
    expect(flyProps().slice(-1)[0]).toMatchObject({ cappedFrom: '2026-09-01' });
  });

  it('renders the Flying runs card and keeps the best fly 10 cards when the only fly row is a 10 m fly', () => {
    const dash = { metric: 'DASH_20YD', value: '3.30', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, notes: null, calculationMetadata: null };
    const meters = { ...fly, metric: 'FLY10M_TIME', runId: null };
    show({ ...individual, reportConfig: { ...individual.reportConfig, charts: { flyRuns: true, sprintRuns: true } }, sprintRunMeasurements: [dash], flyRunMeasurements: [meters] });
    expect(flyProps().slice(-1)[0]).toMatchObject({ reportMode: true, flyRows: [meters] });
    const sprint = sectionProps.mock.calls.filter(([n]) => n === 'SprintRunsCard').map(([, p]) => p as Record<string, unknown>);
    expect(sprint.slice(-1)[0]).toMatchObject({ reportMode: true, showBestFlies: true });
  });

  it('leaves the card out when flying runs is off or there are no fly rows', () => {
    show({ ...individual, reportConfig: { ...individual.reportConfig, charts: { flyRuns: false } }, flyRunMeasurements: [fly] });
    show({ ...individual, reportConfig: { ...individual.reportConfig, charts: { flyRuns: true } } });
    expect(flyProps()).toHaveLength(0);
  });
});

describe('public report: form review videos', () => {
  const runMedia = [{ id: 'r1', sessionDate: '2026-10-15', runLinked: false, title: 'Start review', cue: null, sprintPhase: null, videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk', hasImage: false }];
  const data = (charts: Record<string, unknown>) => ({ ...individual, reportConfig: { ...individual.reportConfig, charts }, runMedia });
  it('links the video when a run section is selected', () => {
    show(data({ sprintRuns: true }));
    expect(screen.getByRole('link', { name: 'Start review' })).toHaveAttribute('href', runMedia[0].videoUrl);
  });
  it('shows nothing without a run section', () => {
    show(data({}));
    expect(screen.queryByText('Form reviews')).toBeNull();
  });
});

describe('public report: force-velocity profile filtered out', () => {
  const reportConfig = { ...individual.reportConfig, charts: { fvProfile: true } };
  it('says there is no profile from verified results, only when flagged', () => {
    show({ ...individual, reportConfig, fvProfileUnverified: true });
    expect(screen.getByText('No force-velocity profile from verified results')).toBeInTheDocument();
  });
  it('says nothing for an old snapshot without the flag', () => {
    show({ ...individual, reportConfig });
    expect(screen.queryByText(/force-velocity profile/i)).not.toBeInTheDocument();
  });
});
