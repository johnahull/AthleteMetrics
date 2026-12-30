/** An athlete sees the sections the coach selected, without any coach control, whatever role they hold elsewhere. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AthleteReportView } from '../AthleteReportView';
import type { Report } from '@/types/report-types';

let payload: unknown;
const orgDetails = vi.hoisted(() => vi.fn((_id?: string | null) => ({ data: { aiEnabled: true, aiEnabledBySiteAdmin: true } })));
vi.mock('@/hooks/use-reports', async () => {
  const { useRef } = await import('react');
  return {
    useGenerateReport: () => useRef({
      mutate: (_v: unknown, o: { onSuccess: (d: unknown) => void }) => o.onSuccess(payload), isPending: false, isError: false,
    }).current,
  };
});
vi.mock('@/hooks/use-report-pdf', () => ({ useReportPdf: () => ({ downloadPdf: vi.fn(), isDownloading: false }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/use-organization-details', () => ({ useOrganizationDetails: orgDetails }));
// A writer of the report's organization: the shared-report page must still be read-only
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'a1', role: 'coach' }, userOrganizations: [{ organizationId: 'o1', role: 'coach' }] }),
}));
vi.mock('../TrendSection', () => ({ TrendSection: () => <div data-testid="section-trends" /> }));
vi.mock('../PercentileRadarSection', () => ({ PercentileRadarSection: () => <div data-testid="section-radar" /> }));
vi.mock('../DistributionSection', () => ({ DistributionSection: () => <div data-testid="section-distribution" /> }));
vi.mock('../FvProfileSection', () => ({ FvProfileSection: () => <div data-testid="section-fv" /> }));
vi.mock('@/components/charts/BenchmarkStandingBar', () => ({ BenchmarkStandingBar: () => <div data-testid="section-standing" /> }));

const SECTIONS = ['trends', 'radar', 'distribution', 'fv', 'standing'];
const comparison = { benchmarkName: 'D1', benchmarkValue: 30, athleteValue: 27, meetsOrExceeds: false, percentageDiff: -10, comparisonOperator: 'gte' };
const data = (charts: Record<string, boolean>, extra: Record<string, unknown> = {}) => ({
  reportConfig: { metrics: ['VERTICAL_JUMP'], charts },
  generatedAt: '2026-10-19T00:00:00Z',
  metricLabels: { VERTICAL_JUMP: 'Vertical Jump' }, metricUnits: { VERTICAL_JUMP: 'in' }, metricFormats: {},
  metricExplanations: { VERTICAL_JUMP: { title: 'Vertical Jump', shortDescription: 's', whatItMeasures: 'w', whyItMatters: 'y', unitNote: 'u' } },
  trends: { VERTICAL_JUMP: {} }, distributions: { VERTICAL_JUMP: {} }, fvProfile: { profileId: 'p1' },
  athlete: {
    userId: 'a1', userName: 'Lucy Ortiz', measurements: { VERTICAL_JUMP: 27 },
    percentiles: { VERTICAL_JUMP: 80, RSI: 70, T_TEST: 60 }, benchmarkComparisons: { VERTICAL_JUMP: [comparison] },
  },
  ...extra,
});
const report = {
  id: 'r1', organizationId: 'o1', createdBy: 'u1', name: 'Fall report', reportType: 'individual', coachingInsights: 'Keep jumping.',
  config: { athleteId: 'a1', timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['VERTICAL_JUMP'] },
} as unknown as Report;

describe('AthleteReportView sections of a shared individual report', () => {
  beforeEach(() => orgDetails.mockClear());

  it('shows every section the coach selected, and the glossary', () => {
    payload = data({ trends: true, radar: true, distribution: true, fvProfile: true, benchmarkStanding: true });
    render(<AthleteReportView report={report} />);
    for (const s of SECTIONS) expect(screen.getByTestId(`section-${s}`)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Glossary of metrics' })).toBeInTheDocument();
  });

  it('hides the sections the coach left out', () => {
    payload = data({});
    render(<AthleteReportView report={report} />);
    expect(screen.getByText('Performance Summary')).toBeInTheDocument();
    for (const s of SECTIONS) expect(screen.queryByTestId(`section-${s}`)).not.toBeInTheDocument();
  });

  it('has no coach control, even for a viewer who is a coach of the organization', () => {
    payload = data({ trends: true });
    render(<AthleteReportView report={report} />);
    expect(screen.getByText('Keep jumping.')).toBeInTheDocument();
    // Only the PDF download and the metric explanation toggle
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Export PDF', 'Explanation for Vertical Jump',
    ]);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(orgDetails).not.toHaveBeenCalledWith('o1');
  });

  it('keeps the insights and says so when there are no verified results', () => {
    payload = data({}, { athlete: { userId: 'a1', userName: 'Lucy Ortiz', measurements: {}, percentiles: {}, benchmarkComparisons: {} } });
    render(<AthleteReportView report={report} />);
    expect(screen.getByText(/No verified results for this athlete/)).toBeInTheDocument();
    expect(screen.getByText('Keep jumping.')).toBeInTheDocument();
  });
});
