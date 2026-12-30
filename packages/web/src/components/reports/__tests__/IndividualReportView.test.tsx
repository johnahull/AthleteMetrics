import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { IndividualReportView } from '../IndividualReportView';
import { useGenerateReport } from '@/hooks/use-reports';
import type { Report } from '@/types/report-types';

vi.mock('@/hooks/use-reports');
vi.mock('@/hooks/use-report-pdf', () => ({
  useReportPdf: () => ({ downloadPdf: vi.fn(), isDownloading: false }),
}));
const authState = vi.hoisted(() => ({
  value: { user: { role: 'coach' } as any, userOrganizations: [{ organizationId: 'org-1', role: 'coach' }] as any },
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => authState.value }));
const llmButtonProps = vi.hoisted(() => ({ calls: [] as any[] }));
vi.mock('@/components/athletes/LlmExportButton', () => ({
  LlmExportButton: (props: any) => {
    llmButtonProps.calls.push(props);
    return <div data-testid="llm-export" />;
  },
}));
vi.mock('../ShareReportDialog', () => ({ ShareReportDialog: () => null }));
vi.mock('../SendReportToAthleteDialog', () => ({ SendReportToAthleteDialog: () => null }));
vi.mock('../CoachingInsightsCard', () => ({ CoachingInsightsCard: () => <div data-testid="insights" /> }));
vi.mock('../ReportMetricsGlossary', () => ({ ReportMetricsGlossary: () => <div data-testid="glossary" /> }));
vi.mock('../MetricExplanation', () => ({ MetricExplanation: ({ label }: { label: string }) => <span>{label}</span> }));
vi.mock('@/components/reports/TrendSection', () => ({ TrendSection: () => null }));
const { sectionProps } = vi.hoisted(() => ({ sectionProps: vi.fn((_name: string, _props: unknown) => null) }));
vi.mock('@/components/reports/PercentileRadarSection', () => ({ PercentileRadarSection: (p: unknown) => sectionProps('PercentileRadarSection', p) }));
vi.mock('@/components/reports/DistributionSection', () => ({ DistributionSection: (p: unknown) => sectionProps('DistributionSection', p) }));
vi.mock('@/components/reports/FvProfileSection', () => ({ FvProfileSection: () => null }));
vi.mock('@/components/charts/TierProgressChart', () => ({ TierProgressChart: () => null }));
vi.mock('@/components/charts/BenchmarkStandingBar', () => ({ BenchmarkStandingBar: () => null }));

const report = {
  id: 'report-1',
  organizationId: 'org-1',
  createdBy: 'user-1',
  name: 'Individual Report',
  reportType: 'individual',
  config: { athleteId: 'ath-1', timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['VERTICAL_JUMP'] },
} as unknown as Report;

function renderWith(
  reportConfig: Record<string, unknown>,
  measurements: Record<string, number> = { VERTICAL_JUMP: 27.5 },
  extra: { metricFormats?: Record<string, unknown>; teamAverages?: Record<string, number>; sprintRunMeasurements?: unknown[]; flyRunMeasurements?: unknown[]; sprintRunsCapped?: boolean; sprintRunsFrom?: string; flyRunsCapped?: boolean; flyRunsFrom?: string; runMedia?: unknown[]; unrankedMetrics?: string[]; distributions?: unknown; percentiles?: Record<string, number>; benchmarkComparisons?: Record<string, unknown[]>; resultNotes?: Record<string, unknown>; unratedNotes?: Record<string, unknown>; stored?: Record<string, unknown>; resultNotesGrowthLine?: boolean; fvProfileUnverified?: boolean } = {},
) {
  const data = {
    metricFormats: extra.metricFormats,
    fvProfileUnverified: extra.fvProfileUnverified,
    sprintRunMeasurements: extra.sprintRunMeasurements,
    flyRunMeasurements: extra.flyRunMeasurements,
    sprintRunsCapped: extra.sprintRunsCapped,
    sprintRunsFrom: extra.sprintRunsFrom,
    flyRunsCapped: extra.flyRunsCapped,
    flyRunsFrom: extra.flyRunsFrom,
    runMedia: extra.runMedia,
    unrankedMetrics: extra.unrankedMetrics,
    distributions: extra.distributions,
    reportType: 'individual',
    reportConfig: { metrics: ['VERTICAL_JUMP'], ...reportConfig },
    generatedAt: '2024-03-15T00:00:00Z',
    metricLabels: { VERTICAL_JUMP: 'Vertical Jump' },
    metricUnits: { VERTICAL_JUMP: 'in' },
    metricExplanations: { VERTICAL_JUMP: { whatItMeasures: 'x' } },
    athlete: {
      userId: 'ath-1',
      userName: 'Test Athlete',
      measurements,
      percentiles: extra.percentiles ?? { VERTICAL_JUMP: 80 },
      teamAverages: extra.teamAverages ?? { VERTICAL_JUMP: 24 },
      benchmarkComparisons: extra.benchmarkComparisons ?? {},
      resultNotes: extra.resultNotes,
      unratedNotes: extra.unratedNotes,
      resultNotesGrowthLine: extra.resultNotesGrowthLine,
    },
  };
  vi.mocked(useGenerateReport).mockReturnValue({
    mutate: (_vars: unknown, opts: { onSuccess: (d: unknown) => void }) => opts.onSuccess(data),
    isPending: false,
    isError: false,
  } as any);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <IndividualReportView report={extra.stored ? { ...report, resultNotes: extra.stored } as Report : report} />
    </QueryClientProvider>,
  );
}

describe('IndividualReportView — LLM export button', () => {
  const setAuth = (user: any, userOrganizations: any) => {
    authState.value = { user, userOrganizations };
    llmButtonProps.calls.length = 0;
  };

  it('passes a report-scoped buildContent', () => {
    setAuth({ role: 'coach' }, [{ organizationId: 'org-1', role: 'coach' }]);
    renderWith({});
    expect(screen.getByTestId('llm-export')).toBeInTheDocument();
    const { buildContent } = llmButtonProps.calls[llmButtonProps.calls.length - 1];
    const out = buildContent('markdown');
    expect(out.content).toContain('# Individual Report');
    expect(out.content).toContain('27.50 in');
  });

  it('shows the button to a user who is an athlete in the first org but a coach in the report org', () => {
    setAuth({ role: 'athlete' }, [
      { organizationId: 'org-0', role: 'athlete' },
      { organizationId: 'org-1', role: 'coach' },
    ]);
    renderWith({});
    expect(screen.getByTestId('llm-export')).toBeInTheDocument();
  });

  it('hides the button from a user who is a coach in the first org but an athlete in the report org', () => {
    setAuth({ role: 'coach' }, [
      { organizationId: 'org-0', role: 'coach' },
      { organizationId: 'org-1', role: 'athlete' },
    ]);
    renderWith({});
    expect(screen.queryByTestId('llm-export')).not.toBeInTheDocument();
  });

  it('shows the button to a site admin', () => {
    setAuth({ role: 'athlete', isSiteAdmin: true }, []);
    renderWith({});
    expect(screen.getByTestId('llm-export')).toBeInTheDocument();
  });
});

describe('IndividualReportView — group comparison columns', () => {
  it('hides Group Average and Percentile when groupComparison is false, keeps Benchmark column', () => {
    renderWith({ groupComparison: false });
    expect(screen.getByText('Best Result')).toBeInTheDocument();
    expect(screen.queryByText('Group Average')).not.toBeInTheDocument();
    expect(screen.queryByText('Percentile')).not.toBeInTheDocument();
    expect(screen.queryByText(/th percentile/)).not.toBeInTheDocument();
    expect(screen.getByText('Benchmarks and notes')).toBeInTheDocument();
  });

  it('shows the columns when the key is missing (legacy report)', () => {
    renderWith({});
    expect(screen.getByText('Group Average')).toBeInTheDocument();
    expect(screen.getByText('Percentile')).toBeInTheDocument();
    expect(screen.getByText('80.0th percentile')).toBeInTheDocument();
  });
});

describe('IndividualReportView — no measurements', () => {
  it('shows an empty state instead of insights and glossary', () => {
    renderWith({}, {});
    expect(screen.getByText(/no verified results/i)).toBeInTheDocument();
    expect(screen.queryByTestId('insights')).not.toBeInTheDocument();
    expect(screen.queryByTestId('glossary')).not.toBeInTheDocument();
  });

  it('shows insights and glossary when there are measurements', () => {
    renderWith({});
    expect(screen.queryByText(/no verified results/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('insights')).toBeInTheDocument();
    expect(screen.getByTestId('glossary')).toBeInTheDocument();
  });
});

describe('IndividualReportView — duration (mm:ss) metrics', () => {
  it('shows the best result and group average as m:ss', () => {
    renderWith({}, { VERTICAL_JUMP: 402.5 }, {
      metricFormats: { VERTICAL_JUMP: { unit: 's', displayFormat: 'duration', decimalPrecision: 1 } },
      teamAverages: { VERTICAL_JUMP: 410 },
    });
    expect(screen.getByText('6:42.5')).toBeInTheDocument();
    expect(screen.getByText('6:50.0')).toBeInTheDocument();
  });

  it('keeps report data saved without metricFormats as before', () => {
    renderWith({}, { VERTICAL_JUMP: 27.5 });
    expect(screen.getByText('27.50 in')).toBeInTheDocument();
  });
});

describe('IndividualReportView — metric groups', () => {
  const metricGroups = [
    { group: 'speed', label: 'Speed', codes: ['DASH_10YD'] },
    { group: 'power', label: 'Power', codes: ['VERTICAL_JUMP'] },
  ];

  function renderGrouped() {
    const data = {
      reportType: 'individual',
      reportConfig: { metrics: ['VERTICAL_JUMP', 'DASH_10YD'] },
      generatedAt: '2024-03-15T00:00:00Z',
      metricLabels: { VERTICAL_JUMP: 'Vertical Jump', DASH_10YD: '10 Yard Dash' },
      metricUnits: { VERTICAL_JUMP: 'in', DASH_10YD: 's' },
      metricExplanations: {},
      metricGroups,
      athlete: {
        userName: 'Test Athlete',
        measurements: { DASH_10YD: 1.7, VERTICAL_JUMP: 27.5 },
        percentiles: {},
        benchmarkComparisons: {
          DASH_10YD: [{ benchmarkName: 'B', benchmarkValue: 1.8, athleteValue: 1.7, meetsOrExceeds: true }],
          VERTICAL_JUMP: [{ benchmarkName: 'B', benchmarkValue: 20, athleteValue: 27.5, meetsOrExceeds: true }],
        },
      },
    };
    vi.mocked(useGenerateReport).mockReturnValue({
      mutate: (_vars: unknown, opts: { onSuccess: (d: unknown) => void }) => opts.onSuccess(data),
      isPending: false,
      isError: false,
    } as any);
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <IndividualReportView report={report} />
      </QueryClientProvider>,
    );
  }

  it('renders a rowgroup heading per group in the performance table, in order', () => {
    renderGrouped();
    const table = screen.getByRole('table');
    const headings = table.querySelectorAll('th[scope="rowgroup"]');
    expect(Array.from(headings).map((h) => h.textContent)).toEqual(['Speed', 'Power']);
    expect(headings[0].getAttribute('colspan')).toBe('5');
    const text = table.textContent!;
    expect(text.indexOf('Speed')).toBeLessThan(text.indexOf('10 Yard Dash'));
    expect(text.indexOf('10 Yard Dash')).toBeLessThan(text.indexOf('Power'));
    expect(text.indexOf('Power')).toBeLessThan(text.indexOf('Vertical Jump'));
  });

  it('renders group headings in the benchmark standing card', () => {
    renderGrouped();
    expect(screen.getByText('Benchmark Standing')).toBeInTheDocument();
    expect(Array.from(document.querySelectorAll('h4')).map((h) => h.textContent)).toEqual(['Speed', 'Power']);
  });
});

describe('IndividualReportView — sprint runs section', () => {
  const rows = [
    { metric: 'DASH_20YD', value: '3.30', date: '2026-09-01', isVerified: true, organizationId: 'org-1', importBatchId: null, notes: null, calculationMetadata: { formula: 'direct_import', runId: 'r1' } },
    { metric: 'DASH_10YD', value: '1.90', date: '2026-09-01', isVerified: true, organizationId: 'org-1', importBatchId: null, notes: null, calculationMetadata: { formula: 'direct_import_split', runId: 'r1', parentMetric: 'DASH_20YD' } },
  ];

  it('shows the sprint runs card when selected and the payload has rows', () => {
    renderWith({ charts: { sprintRuns: true } }, undefined, { sprintRunMeasurements: rows });
    expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument();
    // Saved before levels (no sprintRunsDetail): today's every-run table
    expect(screen.getByRole('rowheader', { name: /Sep 1, 2026/ })).toBeInTheDocument();
  });

  it('shows the summary without the run table at the Summary level', () => {
    renderWith({ charts: { sprintRuns: true, sprintRunsDetail: 'summary' } }, undefined, { sprintRunMeasurements: rows });
    expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Best Top 10 yd mph' })).toBeInTheDocument();
    expect(screen.queryByRole('rowheader', { name: /Sep 1, 2026/ })).not.toBeInTheDocument();
  });

  it('shows the run table at the Every run level, with the capped note when the payload was capped', () => {
    renderWith({ charts: { sprintRuns: true, sprintRunsDetail: 'full' } }, undefined, { sprintRunMeasurements: rows, sprintRunsCapped: true, sprintRunsFrom: '2026-09-01' });
    expect(screen.getByRole('rowheader', { name: /Sep 1, 2026/ })).toBeInTheDocument();
    expect(screen.getByText('From Sep 1, 2026: older runs are not included (that day may be incomplete).')).toBeInTheDocument();
  });

  it('keeps the best fly 10 cards only when the payload has no fly drill rows', () => {
    const { unmount } = renderWith({ charts: { sprintRuns: true } }, undefined, { sprintRunMeasurements: rows });
    expect(screen.getByRole('group', { name: 'Best fly 10 (RI10)' })).toBeInTheDocument();
    unmount();
    const fly = { metric: 'FLY10_TIME_RI10', value: '1.30', date: '2026-09-01', isVerified: true, organizationId: 'org-1', source: 'device' };
    renderWith({ charts: { sprintRuns: true } }, undefined, { sprintRunMeasurements: rows, flyRunMeasurements: [fly] });
    expect(screen.queryByRole('group', { name: 'Best fly 10 (RI10)' })).not.toBeInTheDocument();
  });

  it('keeps the best fly 10 cards when the only fly is a 10 m fly (no yard run-in tile)', () => {
    const fly10m = { metric: 'FLY10M_TIME', value: '1.10', date: '2026-09-01', isVerified: true, organizationId: 'org-1', source: 'manual' };
    renderWith({ charts: { sprintRuns: true } }, undefined, { sprintRunMeasurements: rows, flyRunMeasurements: [fly10m] });
    expect(screen.getByRole('group', { name: 'Best fly 10 (RI10)' })).toBeInTheDocument();
  });

  it('keeps the best fly 10 cards when no fly drill row is usable', () => {
    const bad = { metric: 'FLY10_TIME_RI10', value: '0', date: '2026-09-01', isVerified: true, organizationId: 'org-1', source: 'manual' };
    renderWith({ charts: { sprintRuns: true } }, undefined, { sprintRunMeasurements: rows, flyRunMeasurements: [bad, { ...bad, value: 'NaN' }] });
    expect(screen.getByRole('group', { name: 'Best fly 10 (RI10)' })).toBeInTheDocument();
  });

  it('hides it when the chart is not selected', () => {
    renderWith({ charts: { sprintRuns: false } }, undefined, { sprintRunMeasurements: rows });
    expect(screen.queryByRole('heading', { name: /sprint runs/i })).not.toBeInTheDocument();
  });

  it('hides it for a legacy report with no charts setting', () => {
    renderWith({}, undefined, { sprintRunMeasurements: rows });
    expect(screen.queryByRole('heading', { name: /sprint runs/i })).not.toBeInTheDocument();
  });

  it('hides it when the payload has no rows', () => {
    renderWith({ charts: { sprintRuns: true } });
    expect(screen.queryByRole('heading', { name: /sprint runs/i })).not.toBeInTheDocument();
  });
});

describe('IndividualReportView — flying runs section', () => {
  const fly = { metric: 'FLY10_TIME_RI10', value: '1.10', date: '2026-09-01', isVerified: true, organizationId: 'org-1', importBatchId: 'b1', runId: 'r1', isSplit: false, source: 'device' };

  it('shows the flying runs tiles when selected and the payload has fly rows', () => {
    renderWith({ charts: { flyRuns: true } }, undefined, { flyRunMeasurements: [fly] });
    expect(screen.getByRole('heading', { name: 'Flying runs' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '10 yd run-in' })).toBeInTheDocument();
  });

  it('shows the 20 yd fly tile for a DashR Flying 20 run', () => {
    const run = { date: '2026-09-01', isVerified: true, organizationId: 'org-1', importBatchId: 'b1', runId: 'f20', source: 'device' as const };
    renderWith({ charts: { flyRuns: true } }, undefined, {
      flyRunMeasurements: [
        { ...run, metric: 'FLY20_TIME', value: '2.03', isSplit: false },
        { ...run, metric: 'FLY10_TIME', value: '1.03', isSplit: true },
        { ...run, metric: 'FLY10_TIME_RI30', value: '1.00', isSplit: true },
      ],
    });
    expect(screen.getByRole('group', { name: '20 yd fly' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '30 yd run-in' })).toBeInTheDocument();
  });

  it('says older runs are not included when the fly payload was capped', () => {
    renderWith({ charts: { flyRuns: true } }, undefined, { flyRunMeasurements: [fly], flyRunsCapped: true, flyRunsFrom: '2026-09-01' });
    expect(screen.getByText('From Sep 1, 2026: older runs are not included (that day may be incomplete).')).toBeInTheDocument();
  });

  it('hides it when the chart is not selected or the payload has no fly rows', () => {
    const { unmount } = renderWith({ charts: { flyRuns: false } }, undefined, { flyRunMeasurements: [fly] });
    expect(screen.queryByRole('heading', { name: 'Flying runs' })).not.toBeInTheDocument();
    unmount();
    renderWith({ charts: { flyRuns: true } });
    expect(screen.queryByRole('heading', { name: 'Flying runs' })).not.toBeInTheDocument();
  });
});

describe('IndividualReportView — unranked metrics (issue #805)', () => {
  it('passes the served unranked list to the radar and distribution sections', () => {
    sectionProps.mockClear();
    renderWith(
      { charts: { radar: true, distribution: true } },
      { A: 1, B: 2, C: 3 },
      { percentiles: { A: 1, B: 2, C: 3 }, distributions: { A: { values: [1, 2], athleteValue: 1, direction: 'higher' } }, unrankedMetrics: ['BODY_WEIGHT'] },
    );
    const last = (name: string) => sectionProps.mock.calls.filter(([n]) => n === name).slice(-1)[0]?.[1] as { unrankedMetrics?: string[] };
    expect(last('PercentileRadarSection').unrankedMetrics).toEqual(['BODY_WEIGHT']);
    expect(last('DistributionSection').unrankedMetrics).toEqual(['BODY_WEIGHT']);
  });
});

describe('IndividualReportView — result notes', () => {
  const missed = [{ benchmarkName: 'D1 Jump', benchmarkValue: 30, athleteValue: 27.5, meetsOrExceeds: false, percentageDiff: -8, comparisonOperator: 'gte' }];

  it('shows the chip and note in place of the Meets/Below badge', () => {
    renderWith({}, undefined, {
      benchmarkComparisons: { VERTICAL_JUMP: missed },
      resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Jump height is building toward the target.' } },
    });
    expect(screen.getByTestId('result-chip')).toHaveTextContent('Behind');
    expect(screen.getByTestId('result-chip').className).not.toMatch(/red/);
    expect(screen.getByText('Jump height is building toward the target.')).toBeInTheDocument();
    expect(screen.queryByText(/Below/)).not.toBeInTheDocument();
  });

  it('keeps the Meets/Below badge and renders no chip when the report has no result notes', () => {
    renderWith({}, undefined, { benchmarkComparisons: { VERTICAL_JUMP: missed } });
    expect(screen.queryByTestId('result-note')).not.toBeInTheDocument();
    expect(screen.getByText(/Below/)).toBeInTheDocument();
  });

  it('renders the chip without a note line when the note is null', () => {
    renderWith({}, undefined, {
      benchmarkComparisons: { VERTICAL_JUMP: missed },
      resultNotes: { VERTICAL_JUMP: { band: 'near', note: null } },
    });
    expect(screen.getByTestId('result-chip')).toHaveTextContent('Near');
    expect(screen.queryByTestId('result-note-text')).not.toBeInTheDocument();
  });
});

describe('IndividualReportView — growth line', () => {
  const notes = { VERTICAL_JUMP: { band: 'behind', note: 'Building.' } };
  it('shows the line once under the table when flagged and a note is visible', () => {
    renderWith({}, undefined, { resultNotes: notes, resultNotesGrowthLine: true });
    expect(screen.getAllByTestId('growth-line')).toHaveLength(1);
    expect(screen.getByTestId('growth-line')).toHaveTextContent(/Growth timing affects these results/);
  });
  it('shows nothing without the flag, or when every note is hidden', () => {
    renderWith({}, undefined, { resultNotes: notes });
    expect(screen.queryByTestId('growth-line')).not.toBeInTheDocument();
  });
  it('shows nothing when the only note is hidden', () => {
    renderWith({}, undefined, { resultNotes: { VERTICAL_JUMP: { ...notes.VERTICAL_JUMP, hidden: true } }, resultNotesGrowthLine: true });
    expect(screen.queryByTestId('growth-line')).not.toBeInTheDocument();
  });
});

describe('IndividualReportView — result note editing', () => {
  const missed = [{ benchmarkName: 'D1 Jump', benchmarkValue: 30, athleteValue: 27.5, meetsOrExceeds: false, percentageDiff: -8, comparisonOperator: 'gte' }];
  const setAuth = (user: any, userOrganizations: any) => { authState.value = { user, userOrganizations }; };

  it('a coach saves custom text; the PATCH carries text and hidden and the row shows the response', async () => {
    setAuth({ role: 'coach' }, [{ organizationId: 'org-1', role: 'coach' }]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ stored: {}, resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Coach words', autoNote: 'Auto words' } } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    renderWith({}, undefined, {
      benchmarkComparisons: { VERTICAL_JUMP: missed },
      resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Auto words' } },
    });
    fireEvent.click(screen.getByText('Edit note'));
    const box = screen.getByLabelText('Result note for VERTICAL_JUMP');
    expect(box).toHaveAttribute('placeholder', 'Auto words');
    fireEvent.change(box, { target: { value: 'Coach words' } });
    expect(screen.getByTestId('result-note-counter')).toHaveTextContent('11/200');
    expect(screen.queryByText('Reset to automatic')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(screen.getByTestId('result-note-text')).toHaveTextContent('Coach words'));
    expect(fetchMock).toHaveBeenCalledWith('/api/reports/report-1/result-notes', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ VERTICAL_JUMP: { text: 'Coach words', hidden: false, band: 'behind' } }),
    }));
    vi.unstubAllGlobals();
  });

  it('shows the stale indicator and a reset button, and reset sends null', async () => {
    setAuth({ role: 'coach' }, [{ organizationId: 'org-1', role: 'coach' }]);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ stored: null, resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Auto' } } }) });
    vi.stubGlobal('fetch', fetchMock);
    renderWith({}, undefined, {
      benchmarkComparisons: { VERTICAL_JUMP: missed },
      resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Auto', stale: true } },
    });
    expect(screen.getByTestId('result-note-stale')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Edit note'));
    fireEvent.click(screen.getByText('Reset to automatic'));
    await waitFor(() => expect(screen.queryByTestId('result-note-stale')).not.toBeInTheDocument());
    expect(fetchMock.mock.calls.find((c) => String(c[0]).includes('result-notes'))![1].body).toBe(JSON.stringify({ VERTICAL_JUMP: null }));
    vi.unstubAllGlobals();
  });

  it('a hidden metric shows no chip, but the coach sees the hidden marker', () => {
    setAuth({ role: 'coach' }, [{ organizationId: 'org-1', role: 'coach' }]);
    renderWith({}, undefined, {
      benchmarkComparisons: { VERTICAL_JUMP: missed },
      resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Auto', autoNote: 'Auto', hidden: true } },
    });
    expect(screen.queryByTestId('result-chip')).not.toBeInTheDocument();
    expect(screen.getByTestId('result-note-hidden')).toBeInTheDocument();
  });

  it('an athlete in the report org gets no editor', () => {
    setAuth({ role: 'athlete' }, [{ organizationId: 'org-1', role: 'athlete' }]);
    renderWith({}, undefined, {
      benchmarkComparisons: { VERTICAL_JUMP: missed },
      resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Auto' } },
    });
    expect(screen.getByTestId('result-chip')).toBeInTheDocument();
    expect(screen.queryByText('Edit note')).not.toBeInTheDocument();
  });
});

describe('IndividualReportView — notes on metrics without a status', () => {
  const missed = [{ benchmarkName: 'D1 Jump', benchmarkValue: 30, athleteValue: 27.5, meetsOrExceeds: false, percentageDiff: -8, comparisonOperator: 'gte' }];
  const as = (role: string) => { authState.value = { user: { role }, userOrganizations: [{ organizationId: 'org-1', role }] }; };
  const box = () => screen.getByLabelText('Result note for VERTICAL_JUMP') as HTMLTextAreaElement;
  const entry = (over: Record<string, unknown>) => ({ VERTICAL_JUMP: { text: 'My words', status: null, editedBy: 'u', editedAt: '2026-01-01T00:00:00.000Z', ...over } });
  const reply = (body: unknown) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal('fetch', fetchMock);
    return () => JSON.parse(fetchMock.mock.calls.find((c) => String(c[0]).includes('result-notes'))![1].body);
  };
  afterEach(() => vi.unstubAllGlobals());

  it('a coach adds a note to a metric with no benchmark; it shows without a chip and can be removed', async () => {
    as('coach');
    const sent = reply({ stored: entry({}), resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: 'My words' } } });
    renderWith({}, undefined, { resultNotes: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(box().placeholder).toBe('Write a note about this result');
    expect(screen.queryByRole('button', { name: 'Remove note' })).not.toBeInTheDocument();
    fireEvent.change(box(), { target: { value: 'My words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('result-note-text')).toHaveTextContent('My words'));
    expect(sent()).toEqual({ VERTICAL_JUMP: { text: 'My words', hidden: false, band: null } });
    expect(screen.queryByTestId('result-chip')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit note' }));
    expect(box().value).toBe('My words');
    expect(screen.getByRole('button', { name: 'Remove note' })).toBeInTheDocument();
    expect(screen.queryByText('Reset to automatic')).not.toBeInTheDocument();
  });

  it('a reader sees the note, or a dash when there is nothing to show', () => {
    as('athlete');
    const { unmount } = renderWith({}, undefined, { resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: 'My words' } } });
    expect(screen.getByTestId('result-note-text')).toHaveTextContent('My words');
    expect(screen.queryByRole('button', { name: /note/ })).not.toBeInTheDocument();
    expect(screen.queryByText('-')).not.toBeInTheDocument();
    unmount();
    renderWith({}, undefined, { resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: null, hidden: true } } });
    expect(screen.getByText('-')).toBeInTheDocument();
    expect(screen.queryByTestId('result-note')).not.toBeInTheDocument();
  });

  it('keeps the Meets/Below badge next to an unrated note, and drops it when the metric is hidden', () => {
    const { unmount } = renderWith({}, undefined, { benchmarkComparisons: { VERTICAL_JUMP: missed }, resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: 'My words' } } });
    expect(screen.getByText(/Below/)).toBeInTheDocument();
    unmount();
    renderWith({}, undefined, { benchmarkComparisons: { VERTICAL_JUMP: missed }, resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: null, hidden: true } } });
    expect(screen.queryByText(/Below/)).not.toBeInTheDocument();
    expect(screen.getByText('D1 Jump:')).toBeInTheDocument();
  });

  it('a stale note is prefilled, so saving it again keeps it', async () => {
    as('coach');
    const sent = reply({ stored: entry({}), resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: 'My words' } } });
    renderWith({}, undefined, { resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: null, stale: true } }, stored: entry({ status: 'near' }) });
    expect(screen.getByTestId('result-note-stale')).toHaveTextContent(/your note is not shown/);
    fireEvent.click(screen.getByRole('button', { name: 'Edit note' }));
    expect(box().value).toBe('My words');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByTestId('result-note-stale')).not.toBeInTheDocument());
    expect(sent()).toEqual({ VERTICAL_JUMP: { text: 'My words', hidden: false, band: null } });
  });

  it('un-hiding a metric keeps the text that was written before it was hidden', async () => {
    as('coach');
    const sent = reply({ stored: entry({ status: 'behind' }), resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'My words', autoNote: 'Auto' } }, unratedNotes: {} });
    renderWith({}, undefined, {
      benchmarkComparisons: { VERTICAL_JUMP: missed },
      resultNotes: { VERTICAL_JUMP: { band: 'behind', note: 'Auto', autoNote: 'Auto', hidden: true } },
      stored: entry({ status: 'behind', hidden: true }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Edit note' }));
    expect(box().value).toBe('My words');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Not representative of this day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('result-note-text')).toHaveTextContent('My words'));
    // Only the checkbox changed: no text, so the server keeps the status the note was written at
    expect(sent()).toEqual({ VERTICAL_JUMP: { hidden: false, band: 'behind' } });
  });

  it('hiding a stale note does not send its old text, so it is not restamped as current', async () => {
    as('coach');
    const sent = reply({ stored: entry({ status: 'near', hidden: true }), resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: null, hidden: true } } });
    renderWith({}, undefined, { resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: null, stale: true } }, stored: entry({ status: 'near' }) });
    fireEvent.click(screen.getByRole('button', { name: 'Edit note' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Not representative of this day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent()).toEqual({ VERTICAL_JUMP: { hidden: true, band: null } }));
  });

  it('counts an unrated note for the growth line', () => {
    renderWith({}, undefined, { resultNotes: {}, unratedNotes: { VERTICAL_JUMP: { note: 'My words' } }, resultNotesGrowthLine: true });
    expect(screen.getAllByTestId('growth-line')).toHaveLength(1);
  });
});

describe('IndividualReportView — form reviews section (AM-FEAT-035)', () => {
  const media = [{ id: 'm1', sessionDate: '2026-09-01', runLinked: true, title: 'Drive phase', cue: 'Push the floor', sprintPhase: 'acceleration', videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk', hasImage: false }];

  it('shows the form reviews when sprint runs is selected and the payload has runMedia', () => {
    renderWith({ charts: { sprintRuns: true } }, undefined, { runMedia: media });
    expect(screen.getByRole('heading', { name: 'Form reviews' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Drive phase/ })).toBeInTheDocument();
  });

  it('shows it when only flying runs is selected', () => {
    renderWith({ charts: { flyRuns: true } }, undefined, { runMedia: media });
    expect(screen.getByRole('heading', { name: 'Form reviews' })).toBeInTheDocument();
  });

  it('hides it when neither runs section is selected, or the payload has none', () => {
    const { unmount } = renderWith({ charts: {} }, undefined, { runMedia: media });
    expect(screen.queryByRole('heading', { name: 'Form reviews' })).not.toBeInTheDocument();
    unmount();
    renderWith({ charts: { sprintRuns: true } });
    expect(screen.queryByRole('heading', { name: 'Form reviews' })).not.toBeInTheDocument();
  });
});

describe('IndividualReportView: force-velocity profile filtered out', () => {
  it('says there is no profile from verified results, only when flagged', () => {
    renderWith({ charts: { fvProfile: true } }, undefined, { fvProfileUnverified: true });
    expect(screen.getByText('No force-velocity profile from verified results')).toBeInTheDocument();
  });

  it('says nothing for older data without the flag', () => {
    renderWith({ charts: { fvProfile: true } });
    expect(screen.queryByText(/force-velocity profile/i)).not.toBeInTheDocument();
  });
});
