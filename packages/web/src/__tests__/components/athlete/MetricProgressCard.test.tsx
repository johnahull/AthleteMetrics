/**
 * Component tests for MetricProgressCard
 * Tests sparkline visualization, trend indicators, and color coding
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MetricProgressCard } from '@/components/athlete/MetricProgressCard';

const confettiMock = vi.hoisted(() => vi.fn());
vi.mock('canvas-confetti', () => ({ default: confettiMock }));

// Mock Chart.js component
vi.mock('react-chartjs-2', () => ({
  Line: ({ data, options }: any) => (
    <div data-testid="sparkline-chart" data-chart-values={JSON.stringify(data.datasets[0].data)}>
      Mock Sparkline Chart
    </div>
  ),
}));

const METRIC_LABEL_FIXTURE: Record<string, string> = {
  FLY10_TIME: '10-Yard Fly Time',
  VERTICAL_JUMP: 'Vertical Jump',
};

vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({
    labels: METRIC_LABEL_FIXTURE,
    getLabel: (code: string) => METRIC_LABEL_FIXTURE[code] ?? code,
    formats: { MILE_RUN: { unit: 's', displayFormat: 'duration', decimalPrecision: 1 } },
    isLoading: false,
  }),
}));

describe('MetricProgressCard', () => {
  const mockMeasurements = [
    { value: 1.55, date: '2023-12-15' },
    { value: 1.52, date: '2023-12-20' },
    { value: 1.50, date: '2023-12-25' },
    { value: 1.48, date: '2023-12-28' },
    { value: 1.45, date: '2024-01-01' },
    { value: 1.42, date: '2024-01-05' },
    { value: 1.40, date: '2024-01-10' },
    { value: 1.38, date: '2024-01-15' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Basic Rendering', () => {
    it('should render metric name and current value', () => {
      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mockMeasurements}
          units="s"
        />
      );

      expect(screen.getByText('10-Yard Fly Time')).toBeInTheDocument();
      expect(screen.getByTestId('current-value')).toHaveTextContent('1.38 s');
    });

    it('should render sparkline chart', () => {
      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mockMeasurements}
          units="s"
        />
      );

      expect(screen.getByTestId('sparkline-chart')).toBeInTheDocument();
    });

    it('should display best value', () => {
      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mockMeasurements}
          units="s"
        />
      );

      expect(screen.getByTestId('pr-value')).toHaveTextContent('1.38 s');
    });
  });

  describe('Trend Indicators - Time Metrics (lower is better): latest vs previous test day', () => {
    it('shows "Better than last test" when the latest time is faster beyond the noise band', () => {
      const measurements = [
        { value: 1.20, date: '2023-12-15' },
        { value: 1.45, date: '2024-01-10' },
        { value: 1.40, date: '2024-01-15' },
      ];

      render(<MetricProgressCard metric="FLY10_TIME" displayName="10-Yard Fly Time" measurements={measurements} units="s" />);

      const trendBadge = screen.getByTestId('trend-badge');
      expect(trendBadge).toHaveTextContent('Better than last test');
      expect(trendBadge).toHaveAttribute('aria-label', 'Performance trend: Better than last test');
      expect(trendBadge).toHaveClass('bg-green-700'); // white text >= 4.5:1
      expect(screen.getByTestId('trend-icon-better')).toBeInTheDocument();
      expect(screen.getByTestId('comparison-text')).toHaveClass('text-green-700');
      expect(screen.getByTestId('comparison-text')).toHaveTextContent('0.05 s faster than your last test (Jan 10)');
      expect(screen.queryByTestId('trend-note')).not.toBeInTheDocument();
    });

    it('shows "Lower than last test" and the snapshot sentence when the time is slower', () => {
      const measurements = [
        { value: 1.40, date: '2024-01-10' },
        { value: 1.50, date: '2024-01-15' },
      ];

      render(<MetricProgressCard metric="FLY10_TIME" displayName="10-Yard Fly Time" measurements={measurements} units="s" />);

      const trendBadge = screen.getByTestId('trend-badge');
      expect(trendBadge).toHaveTextContent('Lower than last test');
      expect(trendBadge).not.toHaveTextContent(/declin|worse/i);
      expect(screen.getByTestId('trend-icon-lower')).toBeInTheDocument();
      expect(trendBadge).toHaveClass('bg-slate-600');
      expect(screen.getByTestId('comparison-text')).toHaveClass('text-slate-700');
      expect(screen.getByTestId('comparison-text')).toHaveTextContent('0.1 s slower than your last test (Jan 10)');
      expect(screen.getByTestId('trend-note')).toHaveTextContent('One test is one snapshot');
      expect(screen.getByTestId('trend-note')).not.toHaveTextContent(/Growth spurts/);
    });

    it('shows "About the same" inside the noise band', () => {
      const measurements = [
        { value: 1.50, date: '2024-01-10' },
        { value: 1.48, date: '2024-01-15' },
      ];

      render(<MetricProgressCard metric="FLY10_TIME" displayName="10-Yard Fly Time" measurements={measurements} units="s" />);

      const trendBadge = screen.getByTestId('trend-badge');
      expect(trendBadge).toHaveTextContent('About the same');
      expect(trendBadge).toHaveClass('bg-amber-700'); // white text >= 4.5:1
      expect(screen.getByTestId('trend-icon-same')).toBeInTheDocument();
      expect(screen.getByTestId('comparison-text')).toHaveClass('text-amber-700');
    });
  });

  describe('Trend Indicators - Distance Metrics (higher is better)', () => {
    it('shows better when the jump is higher', () => {
      render(
        <MetricProgressCard
          metric="VERTICAL_JUMP"
          displayName="Vertical Jump"
          measurements={[{ value: 30.0, date: '2024-01-01' }, { value: 31.5, date: '2024-01-05' }]}
          units="in"
        />
      );
      expect(screen.getByTestId('trend-badge')).toHaveTextContent('Better than last test');
      expect(screen.getByTestId('comparison-text')).toHaveTextContent('1.5 in higher than your last test (Jan 1)');
    });

    it('shows lower when the jump drops', () => {
      render(
        <MetricProgressCard
          metric="VERTICAL_JUMP"
          displayName="Vertical Jump"
          measurements={[{ value: 32.0, date: '2024-01-01' }, { value: 30.0, date: '2024-01-05' }]}
          units="in"
        />
      );
      expect(screen.getByTestId('trend-badge')).toHaveTextContent('Lower than last test');
    });
  });

  describe('Youth wording', () => {
    const lower = [{ value: 32.0, date: '2024-01-01' }, { value: 30.0, date: '2024-01-05' }];

    const growth = /Growth spurts/;
    const card = (props: object, ms = lower) =>
      render(<MetricProgressCard metric="VERTICAL_JUMP" displayName="Vertical Jump" measurements={ms} units="in" {...props} />);

    it('hides the growth-spurt sentence while the age is unconfirmed', () => {
      card({ isYouth: true });
      expect(screen.getByTestId('trend-note')).toHaveTextContent('One test is one snapshot');
      expect(screen.getByTestId('trend-note')).not.toHaveTextContent(growth);
    });

    it('shows the growth-spurt sentence once age is confirmed under 14 or unknown', () => {
      card({ isYouth: true, ageConfirmed: true });
      expect(screen.getByTestId('trend-note')).toHaveTextContent('Growth spurts can slow you down for a while. This is normal.');
    });

    it('never shows the growth-spurt sentence for an athlete 14 or older', () => {
      card({ isYouth: false, ageConfirmed: true });
      expect(screen.getByTestId('trend-note')).not.toHaveTextContent(growth);
    });
  });

  describe('data-last-test-date', () => {
    it('ignores dates after today', () => {
      render(
        <MetricProgressCard
          metric="VERTICAL_JUMP"
          displayName="Vertical Jump"
          measurements={[{ value: 30, date: '2024-01-05' }, { value: 31, date: '2999-01-01' }]}
          units="in"
        />,
      );
      expect(screen.getByTestId('metric-progress-card')).toHaveAttribute('data-last-test-date', '2024-01-05');
    });
  });

  describe('Explanation line', () => {
    it('shows the short description under the title', () => {
      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mockMeasurements}
          units="s"
          explanation={{
            code: 'FLY10_TIME',
            title: '10-Yard Fly',
            shortDescription: 'How fast you cover 10 yards at full speed.',
            whatItMeasures: 'x',
            whyItMatters: 'y',
          } as any}
        />
      );
      expect(screen.getByTestId('athlete-metric-short-description')).toHaveTextContent('How fast you cover 10 yards at full speed.');
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty measurements gracefully', () => {
      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={[]}
          units="s"
        />
      );

      expect(screen.getByText('10-Yard Fly Time')).toBeInTheDocument();
      expect(screen.getByTestId('no-measurements')).toBeInTheDocument();
      expect(screen.getByText(/No measurements yet/i)).toBeInTheDocument();
    });

    it('should handle single measurement', () => {
      const singleMeasurement = [{ value: 1.50, date: '2024-01-15' }];

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={singleMeasurement}
          units="s"
        />
      );

      expect(screen.getByTestId('current-value')).toHaveTextContent('1.50 s');
      // Should show chart but no trend
      expect(screen.getByTestId('sparkline-chart')).toBeInTheDocument();
      expect(screen.queryByTestId('trend-badge')).not.toBeInTheDocument();
    });

    it('should handle < 10 measurements', () => {
      const fewMeasurements = [
        { value: 1.50, date: '2024-01-01' },
        { value: 1.45, date: '2024-01-05' },
        { value: 1.40, date: '2024-01-10' },
      ];

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={fewMeasurements}
          units="s"
        />
      );

      expect(screen.getByTestId('current-value')).toHaveTextContent('1.40 s');
      expect(screen.getByTestId('sparkline-chart')).toBeInTheDocument();
    });

    it('should handle all improving measurements', () => {
      const allImproving = Array.from({ length: 10 }, (_, i) => ({
        value: 1.60 - i * 0.02, // Consistently improving
        date: `2024-01-${String(i + 1).padStart(2, '0')}`,
      }));

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={allImproving}
          units="s"
        />
      );

      // Each step (0.02 s) is inside the 0.03 s noise band for a 10-yd fly
      const trendBadge = screen.getByTestId('trend-badge');
      expect(trendBadge).toHaveTextContent('About the same');
    });

    it('should handle all declining measurements', () => {
      const allDeclining = Array.from({ length: 10 }, (_, i) => ({
        value: 1.40 + i * 0.05, // Consistently slower
        date: `2024-01-${String(i + 1).padStart(2, '0')}`,
      }));

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={allDeclining}
          units="s"
        />
      );

      const trendBadge = screen.getByTestId('trend-badge');
      expect(trendBadge).toHaveTextContent('Lower than last test');
    });
  });

  describe('Sparkline Visualization', () => {
    it('should pass correct data to chart', () => {
      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mockMeasurements}
          units="s"
        />
      );

      const chart = screen.getByTestId('sparkline-chart');
      const chartData = JSON.parse(chart.getAttribute('data-chart-values') || '[]');

      // Should have data points
      expect(chartData.length).toBeGreaterThan(0);
      expect(chartData.length).toBeLessThanOrEqual(10);
    });

    it('should limit sparkline to 10 measurements', () => {
      const manyMeasurements = Array.from({ length: 20 }, (_, i) => ({
        value: 1.5 - i * 0.01,
        date: `2024-01-${String(i + 1).padStart(2, '0')}`,
      }));

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={manyMeasurements}
          units="s"
        />
      );

      const chart = screen.getByTestId('sparkline-chart');
      const chartData = JSON.parse(chart.getAttribute('data-chart-values') || '[]');

      expect(chartData.length).toBe(10);
    });
  });

  describe('Visual Design', () => {
    it('should render with card styling', () => {
      const { container } = render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mockMeasurements}
          units="s"
        />
      );

      const cardElement = container.querySelector('[data-testid="metric-progress-card"]');
      expect(cardElement).toBeInTheDocument();
    });

    it('should have proper data-testid attributes', () => {
      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mockMeasurements}
          units="s"
        />
      );

      expect(screen.getByTestId('metric-progress-card')).toBeInTheDocument();
      // The E2E recency-order check reads the latest test day from here
      expect(screen.getByTestId('metric-progress-card')).toHaveAttribute('data-last-test-date', '2024-01-15');
      expect(screen.getByTestId('current-value')).toBeInTheDocument();
      expect(screen.getByTestId('pr-value')).toBeInTheDocument();
      expect(screen.getByTestId('trend-badge')).toBeInTheDocument();
      expect(screen.getByTestId('comparison-text')).toBeInTheDocument();
      expect(screen.getByTestId('sparkline-chart')).toBeInTheDocument();
    });
  });

  describe('Best Per Date Filtering', () => {
    it('should show only best value per date for time metrics (lower is better)', () => {
      // Two measurements on same date - should show only the better (lower) one
      const measurementsWithDuplicateDates = [
        { value: 1.55, date: '2024-01-01' },
        { value: 1.50, date: '2024-01-01' }, // Better time (lower)
        { value: 1.48, date: '2024-01-05' },
        { value: 1.52, date: '2024-01-05' }, // Worse time (higher)
      ];

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={measurementsWithDuplicateDates}
          units="s"
        />
      );

      const chart = screen.getByTestId('sparkline-chart');
      const chartData = JSON.parse(chart.getAttribute('data-chart-values') || '[]');

      // Should have only 2 data points (one per date, best only)
      expect(chartData.length).toBe(2);
      // First date should show 1.50 (the lower/better time)
      expect(chartData[0]).toBe(1.50);
      // Second date should show 1.48 (the lower/better time)
      expect(chartData[1]).toBe(1.48);
    });

    it('should show only best value per date for distance metrics (higher is better)', () => {
      // Two measurements on same date - should show only the better (higher) one
      const measurementsWithDuplicateDates = [
        { value: 30.0, date: '2024-01-01' },
        { value: 32.0, date: '2024-01-01' }, // Better jump (higher)
        { value: 31.0, date: '2024-01-05' }, // Worse jump (lower)
        { value: 34.0, date: '2024-01-05' }, // Better jump (higher)
      ];

      render(
        <MetricProgressCard
          metric="VERTICAL_JUMP"
          displayName="Vertical Jump"
          measurements={measurementsWithDuplicateDates}
          units="in"
        />
      );

      const chart = screen.getByTestId('sparkline-chart');
      const chartData = JSON.parse(chart.getAttribute('data-chart-values') || '[]');

      // Should have only 2 data points (one per date, best only)
      expect(chartData.length).toBe(2);
      // First date should show 32.0 (the higher/better jump)
      expect(chartData[0]).toBe(32.0);
      // Second date should show 34.0 (the higher/better jump)
      expect(chartData[1]).toBe(34.0);
    });

    it('should show current value from best per date data', () => {
      // Multiple measurements on most recent date
      const measurementsWithDuplicates = [
        { value: 1.55, date: '2024-01-01' },
        { value: 1.48, date: '2024-01-10' }, // Better time on recent date
        { value: 1.52, date: '2024-01-10' }, // Worse time on recent date
      ];

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={measurementsWithDuplicates}
          units="s"
        />
      );

      // Current value should be the best from the most recent date (1.48)
      expect(screen.getByTestId('current-value')).toHaveTextContent('1.48 s');
    });

    it('should calculate trend using filtered best-per-date data', () => {
      // Measurements that look declining when including all, but improving when filtered
      // Using larger differences to ensure trend detection threshold is met
      const mixedMeasurements = [
        { value: 1.80, date: '2024-01-01' }, // Day 1: 1.80 is the only measurement
        { value: 1.90, date: '2024-01-05' }, // Day 2: worse attempt
        { value: 1.60, date: '2024-01-05' }, // Day 2: better attempt - this is the best
        { value: 1.85, date: '2024-01-10' }, // Day 3: worse attempt
        { value: 1.45, date: '2024-01-10' }, // Day 3: better attempt - this is the best
      ];

      render(
        <MetricProgressCard
          metric="FLY10_TIME"
          displayName="10-Yard Fly Time"
          measurements={mixedMeasurements}
          units="s"
        />
      );

      // Best per day goes 1.80 -> 1.60 -> 1.45, so the latest day is better than the previous day
      const trendBadge = screen.getByTestId('trend-badge');
      expect(trendBadge).toHaveTextContent('Better than last test');
    });
  });
  describe('Tracking metrics (no better/worse direction)', () => {
    const momentum = [
      { value: 400, date: '2023-12-15' },
      { value: 410, date: '2023-12-20' },
      { value: 420, date: '2023-12-25' },
      { value: 480, date: '2023-12-28' },
      { value: 500, date: '2024-01-01' },
      { value: 520, date: '2024-01-05' },
    ];

    it('shows no trend badge or comparison text', () => {
      render(
        <MetricProgressCard metric="MOMENTUM" displayName="Momentum" measurements={momentum} units="kg*m/s" metricType="tracking" />
      );
      expect(screen.queryByTestId('trend-badge')).not.toBeInTheDocument();
      expect(screen.queryByTestId('comparison-text')).not.toBeInTheDocument();
    });

    it('still shows a trend for a performance metric', () => {
      render(
        <MetricProgressCard metric="MOMENTUM" displayName="Momentum" measurements={momentum} units="kg*m/s" metricType="higher_is_better" />
      );
      expect(screen.getByTestId('trend-badge')).toBeInTheDocument();
    });
  });
  describe('Tracking metrics: no PR affordances', () => {
    const recentPr = {
      metric: 'MOMENTUM',
      value: 520,
      date: new Date().toISOString().split('T')[0],
      isRecent: true,
      improvementText: 'Improved 10% from last PR',
    } as any;
    const today = new Date();
    const d = (n: number) => {
      const x = new Date(today);
      x.setDate(x.getDate() - n);
      return x.toISOString().split('T')[0];
    };
    const recent = [
      { value: 400, date: d(40) },
      { value: 450, date: d(20) },
      { value: 520, date: d(1) },
    ];

    it('shows no New PR badge, improvement text, best-in-90d badge or confetti for tracking', () => {
      render(
        <MetricProgressCard metric="MOMENTUM" displayName="Momentum" measurements={recent} units="kg*m/s" personalRecord={recentPr} metricType="tracking" />
      );
      expect(screen.queryByTestId('new-pr-badge')).not.toBeInTheDocument();
      expect(screen.queryByText(/Improved 10% from last PR/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Best in last 90d/i)).not.toBeInTheDocument();
      expect(confettiMock).not.toHaveBeenCalled();
    });

    it('hides the PR row for tracking but keeps it for lower_is_better', () => {
      const { unmount } = render(
        <MetricProgressCard metric="MOMENTUM" displayName="Momentum" measurements={recent} units="kg*m/s" personalRecord={recentPr} metricType="tracking" />
      );
      expect(screen.queryByTestId('pr-value')).toBeNull();
      expect(screen.queryByText('PR:')).toBeNull();
      unmount();
      render(
        <MetricProgressCard metric="MOMENTUM" displayName="Momentum" measurements={recent} units="kg*m/s" personalRecord={recentPr} metricType="lower_is_better" />
      );
      expect(screen.getByTestId('pr-value')).toBeInTheDocument();
    });

    it('still shows them for a performance metric', () => {
      render(
        <MetricProgressCard metric="MOMENTUM" displayName="Momentum" measurements={recent} units="kg*m/s" personalRecord={recentPr} metricType="higher_is_better" />
      );
      expect(screen.getByTestId('new-pr-badge')).toBeInTheDocument();
      expect(screen.getByText(/Improved 10% from last PR/)).toBeInTheDocument();
      expect(screen.getByText(/Best in last 90d/i)).toBeInTheDocument();
      expect(confettiMock).toHaveBeenCalled();
    });
  });

  describe('duration (mm:ss) metrics', () => {
    it('shows the current and PR values as mm:ss without the seconds unit', () => {
      render(
        <MetricProgressCard
          metric="MILE_RUN"
          displayName="Mile Run"
          measurements={[{ value: 402.5, date: '2024-02-01' }]}
          units="s"
          metricType="lower_is_better"
        />
      );
      expect(screen.getByTestId('current-value')).toHaveTextContent(/^6:42\.5$/);
      expect(screen.getByTestId('pr-value')).toHaveTextContent(/^6:42\.5$/);
    });
  });

  describe('Standing line and Set as goal', () => {
    const vj = [{ value: 27.5, date: '2026-10-02' }];
    const recent = '2026-10-02';
    const tier = (overrides: Record<string, unknown> = {}) => ({
      kind: 'tier' as const,
      bestValue: 27.5,
      bestDate: recent,
      nextTierBoundary: 30,
      comparison: {
        benchmarkName: 'VJ', benchmarkValue: 27.5, athleteValue: 27.5, meetsOrExceeds: true, percentageDiff: 0,
        comparisonOperator: 'range', tierName: 'Good', nextTierName: 'Elite', distanceToNextTier: 2.5, isBestTier: false,
      },
      ...overrides,
    });
    const renderCard = (props: Record<string, unknown>) =>
      render(<MetricProgressCard metric="VERTICAL_JUMP" displayName="Vertical Jump" measurements={vj} units="in" {...props} />);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-03T12:00:00'));
    });
    afterEach(() => vi.useRealTimers());

    it('14+: tier name and distance to the next tier, from the best result, and a Set as goal link', () => {
      renderCard({ standing: tier() });
      expect(screen.getByTestId('standing-line')).toHaveTextContent('Based on your best result (Oct 2): Good, 2.5 in to Elite');
      expect(screen.getByTestId('standing-line')).not.toHaveTextContent('over 6 months old');
      expect(screen.getByRole('link', { name: /set as goal/i })).toHaveAttribute('href', '/my-goals?metric=VERTICAL_JUMP&target=30');
    });

    it('notes a best result older than 6 months', () => {
      renderCard({ standing: tier({ bestDate: '2026-05-01' }) });
      expect(screen.getByTestId('standing-line')).toHaveTextContent('(May 1, over 6 months old)');
    });

    it('14+ without a tier: peer percentile text', () => {
      renderCard({ standing: { kind: 'peer', percentile: 80, bestDate: recent } });
      expect(screen.getByTestId('standing-line')).toHaveTextContent('Based on your best result (Oct 2): TOP 25%: Better than 3 out of 4 peers');
      expect(screen.queryByRole('link', { name: /set as goal/i })).not.toBeInTheDocument();
    });

    it('under 14: above / below average for your age only, no tier names or goal link', () => {
      renderCard({ isYouth: true, standing: { kind: 'average', status: 'below', bestDate: recent } });
      expect(screen.getByTestId('standing-line')).toHaveTextContent('Based on your best result (Oct 2): Below average for your age');

      renderCard({ isYouth: true, standing: tier() });
      expect(screen.getAllByTestId('standing-line')).toHaveLength(1); // a tier standing is never shown under 14
      expect(screen.queryByText(/Elite|Good/)).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /set as goal/i })).not.toBeInTheDocument();
    });

    it('no standing: no line, no goal link', () => {
      renderCard({});
      expect(screen.queryByTestId('standing-line')).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /set as goal/i })).not.toBeInTheDocument();
    });

    it('hides Set as goal when the next tier is within the noise band, or at the top tier', () => {
      // vertical jump noise band is 1.0 in: 27.5 -> 28.3 is noise
      renderCard({ standing: tier({ nextTierBoundary: 28.3 }) });
      expect(screen.queryByRole('link', { name: /set as goal/i })).not.toBeInTheDocument();

      renderCard({ standing: tier({ nextTierBoundary: null, comparison: { ...tier().comparison, isBestTier: true, nextTierName: null } }) });
      expect(screen.queryByRole('link', { name: /set as goal/i })).not.toBeInTheDocument();
      expect(screen.getAllByTestId('standing-line')[1]).toHaveTextContent('Good, Top tier ✓');
    });
  });
});
