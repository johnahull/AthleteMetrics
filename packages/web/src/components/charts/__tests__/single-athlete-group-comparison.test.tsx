/**
 * A "group" of one athlete (all an athlete may see of their organization) is no comparison: no Group Average
 * line or point, and no radar percentiles.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const captured: { data?: any } = {};
vi.mock('react-chartjs-2', () => {
  const capture = ({ data }: any) => {
    captured.data = data;
    return <div data-testid="chart" />;
  };
  return { Line: capture, Scatter: capture, Radar: capture, Chart: capture };
});

const configs: Record<string, any> = {
  VERTICAL_JUMP: { label: 'Vertical Jump', unit: 'in', lowerIsBetter: false, displayFormat: 'decimal' },
  FLY10_TIME: { label: 'Fly 10', unit: 's', lowerIsBetter: true, displayFormat: 'decimal' },
};
vi.mock('@/hooks/use-metric-config', () => ({
  useMetricConfig: () => ({ getMetricConfig: (code: string) => configs[code] ?? null, isLoaded: true, metricsMap: {} }),
}));

import { LineChart } from '../LineChart';
import { ScatterPlotChart } from '../ScatterPlotChart';
import { ConnectedScatterChart } from '../ConnectedScatterChart';
import { RadarChart } from '../RadarChart';

const config = { type: 'line_chart', title: 'Chart', showLegend: false, showTooltips: true, responsive: true } as any;
const stat = { count: 2, mean: 2, median: 2, min: 1, max: 3, std: 1, variance: 1, percentiles: {} } as any;
const statistics = { VERTICAL_JUMP: stat, FLY10_TIME: stat };
const metrics = ['VERTICAL_JUMP', 'FLY10_TIME'];
const dates = [new Date('2024-01-01'), new Date('2024-02-01')];

const trends = (ids: string[]) =>
  ids.flatMap((id) => metrics.map((metric) => ({
    athleteId: id, athleteName: id, metric,
    data: dates.map((date) => ({ date, value: 2, groupAverage: 2, isPersonalBest: false })),
  })));
const points = (ids: string[]) =>
  ids.flatMap((id) => metrics.map((metric) => ({ athleteId: id, athleteName: id, metric, value: 2, date: dates[0] })));
const multi = (ids: string[]) =>
  ids.map((id) => ({
    athleteId: id, athleteName: id,
    metrics: { VERTICAL_JUMP: 2, FLY10_TIME: 2 },
    percentileRanks: { VERTICAL_JUMP: 50, FLY10_TIME: 50 },
  }));

const labels = () => captured.data.datasets.map((d: any) => d.label);

const show = (node: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

const charts = {
  LineChart: (ids: string[]) => <LineChart data={trends(ids).filter((t) => t.metric === 'VERTICAL_JUMP') as any} config={config} statistics={statistics} />,
  ScatterPlotChart: (ids: string[]) => <ScatterPlotChart data={points(ids) as any} config={config} statistics={statistics} />,
  ConnectedScatterChart: (ids: string[]) => <ConnectedScatterChart data={trends(ids) as any} config={config} statistics={statistics} />,
};

describe('charts: no group comparison from a single athlete', () => {
  beforeEach(() => {
    captured.data = undefined;
  });

  describe.each(Object.entries(charts))('%s', (_name, chart) => {
    it('shows the group average for two athletes', () => {
      show(chart(['amy', 'bob']));
      expect(labels()).toContain('Group Average');
    });

    it('shows none for one athlete', () => {
      show(chart(['amy']));
      expect(labels()).not.toContain('Group Average');
      expect(screen.queryByText(/Group Average/)).not.toBeInTheDocument();
    });
  });

  it('RadarChart compares two athletes', () => {
    render(<RadarChart data={multi(['amy', 'bob'])} config={config} statistics={statistics} />);
    expect(labels()).toContain('Group Average');
    expect(screen.getByText(/relative to group/)).toBeInTheDocument();
  });

  it('RadarChart draws no percentile chart for one athlete with group statistics', () => {
    render(<RadarChart data={multi(['amy'])} config={config} statistics={statistics} />);
    expect(screen.queryByTestId('chart')).not.toBeInTheDocument();
    expect(screen.queryByText(/relative to group|percentile/i)).not.toBeInTheDocument();
    expect(screen.getByText(/at least 2 athletes/)).toBeInTheDocument();
  });

  it('RadarChart still plots a report athlete from precomputed percentile ranks', () => {
    render(<RadarChart data={multi(['amy'])} config={config} />);
    expect(captured.data.datasets[0].data).toEqual([50, 50]);
  });
});
