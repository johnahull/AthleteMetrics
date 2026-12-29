import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { AthleteReportView } from '../AthleteReportView';
import type { Report, IndividualReportData, TeamReportData } from '@/types/report-types';

const individualData: Partial<IndividualReportData> | Record<string, unknown> = {
  athlete: { userName: 'Lucy Ortiz', measurements: { FLY10_TIME: 1.2 }, percentiles: {}, benchmarkComparisons: {} },
  generatedAt: '2026-10-19T00:00:00Z',
  metricLabels: {}, metricUnits: {}, metricFormats: {},
};
const teamData: Partial<TeamReportData> | Record<string, unknown> = {
  teamStatistics: [], athleteRankings: [], teamName: 'U16', timeframe: { type: 'all' },
  reportConfig: { timeframe: { type: 'all' } }, generatedAt: '2026-10-19T00:00:00Z',
  metricLabels: {}, metricUnits: {}, metricFormats: {},
};
let payload: unknown = individualData;

// Real flow: first render has no data, the generate response arrives afterwards
vi.mock('@/hooks/use-reports', () => ({
  useGenerateReport: () => ({
    mutate: (_vars: unknown, opts: { onSuccess: (d: unknown) => void }) => {
      setTimeout(() => opts.onSuccess(payload), 0);
    },
    isPending: false,
    isError: false,
  }),
}));
vi.mock('@/hooks/use-report-pdf', () => ({ useReportPdf: () => ({ downloadPdf: vi.fn(), isDownloading: false }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/use-metric-labels', () => ({ useMetricLabels: () => {
    // a real hook, as in production (react-query), so a changed hook count is detected
    useState(0);
    return { getLabel: (c: string) => c, types: {} };
  } }));
vi.mock('@/hooks/useContextualLabels', () => ({ useContextualLabels: () => ({ athlete: 'Athlete', athletes: 'Athletes' }) }));
vi.mock('@/hooks/use-teams', () => ({ useTeams: () => ({ data: [] }) }));
vi.mock('@/hooks/use-organization-details', () => ({ useOrganizationDetails: () => ({ data: undefined }) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'a1', role: 'athlete' }, userOrganizations: [] }) }));

const report = (reportType: string): Report =>
  ({
    id: 'r1', organizationId: 'o1', createdBy: 'u1', name: 'Evaluation 10/13/26 - Lucy Ortiz', reportType,
    config: { athleteId: 'a1', timeframe: { type: 'all' } }, isTemplate: false, isPinned: false, createdAt: '2026-10-19T00:00:00Z',
  }) as unknown as Report;

describe('AthleteReportView hook order', () => {
  beforeEach(() => { payload = individualData; });

  it('renders an individual report once its data arrives (no hook-count change)', async () => {
    payload = individualData;
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByText('Lucy Ortiz')).toBeInTheDocument());
    expect(screen.queryByText('Loading report...')).not.toBeInTheDocument();
  });

  it('names the metrics without a verified result, and nothing for older data without the field', async () => {
    payload = { ...individualData, metricLabels: { RSI: 'Reactive Strength' }, metricsWithoutResults: ['RSI', 'T_TEST'] };
    const { unmount } = render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByText('No verified results for: Reactive Strength, T_TEST')).toBeInTheDocument());
    unmount();
    payload = individualData;
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByText('Lucy Ortiz')).toBeInTheDocument());
    expect(screen.queryByText(/No verified results/)).not.toBeInTheDocument();
  });

  it('shows the sprint runs card to the athlete when the report selected it', async () => {
    const row = (metric: string, value: string, extra: Record<string, unknown> = {}) => ({
      metric, value, date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, notes: null,
      calculationMetadata: { formula: 'direct_import', runId: 'r1', ...extra },
    });
    payload = {
      ...individualData,
      reportConfig: { metrics: ['FLY10_TIME'], charts: { sprintRuns: true } },
      sprintRunMeasurements: [row('DASH_20YD', '3.30'), row('DASH_10YD', '1.90', { formula: 'direct_import_split', parentMetric: 'DASH_20YD' })],
    };
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument());
    // No fly drill rows in the payload: the card keeps its own best fly 10 cards
    expect(screen.getByRole('group', { name: 'Best fly 10 (RI10)' })).toBeInTheDocument();
  });

  it('shows the sprint runs summary without the run table at the Summary level', async () => {
    const row = (metric: string, value: string, extra: Record<string, unknown> = {}) => ({
      metric, value, date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, notes: null,
      calculationMetadata: { formula: 'direct_import', runId: 'r1', ...extra },
    });
    payload = {
      ...individualData,
      reportConfig: { metrics: ['FLY10_TIME'], charts: { sprintRuns: true, sprintRunsDetail: 'summary' } },
      sprintRunMeasurements: [row('DASH_20YD', '3.30'), row('DASH_10YD', '1.90', { formula: 'direct_import_split', parentMetric: 'DASH_20YD' })],
    };
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument());
    expect(screen.getByRole('group', { name: 'Best Top 10 yd mph' })).toBeInTheDocument();
    expect(screen.queryByRole('rowheader', { name: /Sep 1, 2026/ })).not.toBeInTheDocument();
  });

  it('shows the growth line once when flagged and a note is visible, nothing without the flag', async () => {
    const withNotes = { ...individualData, athlete: { ...(individualData as any).athlete, resultNotes: { FLY10_TIME: { band: 'behind', note: 'Building.' } } } };
    payload = { ...withNotes, athlete: { ...withNotes.athlete, resultNotesGrowthLine: true } };
    const { unmount } = render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getAllByTestId('growth-line')).toHaveLength(1));
    unmount();
    payload = withNotes;
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByText('Lucy Ortiz')).toBeInTheDocument());
    expect(screen.queryByTestId('growth-line')).not.toBeInTheDocument();
  });

  it('shows a coach note on a metric without a status: no chip, no editor, no dash', async () => {
    payload = { ...individualData, athlete: { ...(individualData as any).athlete, resultNotes: {}, unratedNotes: { FLY10_TIME: { note: 'Coach words' } } } };
    const { unmount } = render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByTestId('result-note-text')).toHaveTextContent('Coach words'));
    expect(screen.getByText('Benchmarks and notes')).toBeInTheDocument();
    expect(screen.queryByTestId('result-chip')).not.toBeInTheDocument();
    expect(screen.queryByText('-')).not.toBeInTheDocument();
    unmount();
    payload = individualData;
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByText('-')).toBeInTheDocument());
  });

  it('drops the best fly 10 cards when the payload has fly drill rows', async () => {
    const row = (metric: string, value: string, extra: Record<string, unknown> = {}) => ({
      metric, value, date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, notes: null,
      calculationMetadata: { formula: 'direct_import', runId: 'r1', ...extra },
    });
    payload = {
      ...individualData,
      reportConfig: { metrics: ['FLY10_TIME'], charts: { sprintRuns: true } },
      sprintRunMeasurements: [row('DASH_20YD', '3.30'), row('DASH_10YD', '1.90', { formula: 'direct_import_split', parentMetric: 'DASH_20YD' })],
      flyRunMeasurements: [{ metric: 'FLY10_TIME_RI10', value: '1.30', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, runId: null, source: 'manual' }],
    };
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument());
    expect(screen.queryByRole('group', { name: 'Best fly 10 (RI10)' })).not.toBeInTheDocument();
  });

  it('keeps the best fly 10 cards when the only fly is a 10 m fly (no yard run-in tile)', async () => {
    const row = (metric: string, value: string, extra: Record<string, unknown> = {}) => ({
      metric, value, date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, notes: null,
      calculationMetadata: { formula: 'direct_import', runId: 'r1', ...extra },
    });
    payload = {
      ...individualData,
      reportConfig: { metrics: ['FLY10_TIME'], charts: { sprintRuns: true } },
      sprintRunMeasurements: [row('DASH_20YD', '3.30'), row('DASH_10YD', '1.90', { formula: 'direct_import_split', parentMetric: 'DASH_20YD' })],
      flyRunMeasurements: [{ metric: 'FLY10M_TIME', value: '1.10', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, runId: null, source: 'manual' }],
    };
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument());
    expect(screen.getByRole('group', { name: 'Best fly 10 (RI10)' })).toBeInTheDocument();
  });

  it('keeps the best fly 10 cards when no fly drill row is usable', async () => {
    const row = (metric: string, value: string, extra: Record<string, unknown> = {}) => ({
      metric, value, date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, notes: null,
      calculationMetadata: { formula: 'direct_import', runId: 'r1', ...extra },
    });
    payload = {
      ...individualData,
      reportConfig: { metrics: ['FLY10_TIME'], charts: { sprintRuns: true } },
      sprintRunMeasurements: [row('DASH_20YD', '3.30'), row('DASH_10YD', '1.90', { formula: 'direct_import_split', parentMetric: 'DASH_20YD' })],
      flyRunMeasurements: [{ metric: 'FLY10_TIME_RI10', value: 'NaN', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: null, runId: null, source: 'manual' }],
    };
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument());
    expect(screen.getByRole('group', { name: 'Best fly 10 (RI10)' })).toBeInTheDocument();
  });

  it('shows the flying runs card to the athlete when the report selected it', async () => {
    payload = {
      ...individualData,
      reportConfig: { metrics: ['FLY10_TIME'], charts: { flyRuns: true } },
      flyRunMeasurements: [
        { metric: 'FLY10_TIME', value: '1.02', date: '2026-09-01', isVerified: true, organizationId: 'o1', importBatchId: 'b1', runId: 'r1', isSplit: false, source: 'device' },
      ],
    };
    render(<AthleteReportView report={report('individual')} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Flying runs' })).toBeInTheDocument());
    expect(screen.getByRole('group', { name: '20 yd run-in' })).toBeInTheDocument();
  });

  it('renders a team report once its data arrives', async () => {
    payload = teamData;
    render(<AthleteReportView report={report('team')} />);
    await waitFor(() => expect(screen.getByText('Evaluation 10/13/26 - Lucy Ortiz')).toBeInTheDocument());
    expect(screen.queryByText('Loading report...')).not.toBeInTheDocument();
  });
});
