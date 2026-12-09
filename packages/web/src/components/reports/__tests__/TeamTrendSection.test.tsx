import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { TeamTrendSection } from '../TeamTrendSection';
import { TrendSection } from '../TrendSection';
import type { TeamReportTrends } from '@shared/report-trends-types';

// Mock Chart.js's Line to avoid canvas rendering in happy-dom.
vi.mock('react-chartjs-2', () => ({
  Line: vi.fn(({ data }: any) => (
    <div data-testid="mock-line">
      <div data-testid="line-datasets">{data.datasets?.length ?? 0}</div>
    </div>
  )),
}));

const trends: TeamReportTrends = {
  VJ: {
    teamSeries: [
      { date: '2024-01-01', value: 24 },
      { date: '2024-02-01', value: 26 },
    ],
    athleteSeries: [
      { athleteId: 'u1', athleteName: 'A', series: [{ date: '2024-01-01', value: 25 }, { date: '2024-02-01', value: 27 }] },
    ],
    direction: 'higher',
    delta: { from: 24, to: 26, pct: 8.3 },
    benchmark: { kind: 'none' },
  },
};

describe('TeamTrendSection', () => {
  it('renders the team trend section (team-average bold line + faint background series) when trends present', () => {
    render(<TeamTrendSection trends={trends} metricLabels={{ VJ: 'Vertical Jump' }} />);
    expect(screen.getByTestId('team-trend-section')).toBeInTheDocument();
    expect(screen.getByText('Vertical Jump')).toBeInTheDocument();
    expect(screen.getByTestId('mock-line')).toBeInTheDocument();
    // Main dataset + 1 background athlete series = 2 datasets.
    expect(screen.getByTestId('line-datasets')).toHaveTextContent('2');
    expect(document.querySelector('[data-chart-metric="VJ"]')).toBeTruthy();
  });

  it('renders nothing when trends is empty', () => {
    const { container } = render(<TeamTrendSection trends={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("tracking metrics (direction 'none')", () => {
  const trackingTeam: TeamReportTrends = {
    HEIGHT: {
      teamSeries: [{ date: '2024-01-01', value: 57.7 }, { date: '2024-02-01', value: 58.6 }],
      athleteSeries: [],
      direction: 'none',
      delta: { from: 57.7, to: 58.6, pct: 1.6 },
      benchmark: { kind: 'none' },
    },
  };

  it('team: no direction cue, no improvement wording, neutral change on the card', () => {
    render(<TeamTrendSection trends={trackingTeam} metricLabels={{ HEIGHT: 'Height' }} metricUnits={{ HEIGHT: 'in' }} />);
    expect(screen.queryByText(/Higher is better/)).not.toBeInTheDocument();
    expect(screen.queryByText(/improvement/)).not.toBeInTheDocument();
    expect(screen.getByText('+0.9 in')).toBeInTheDocument();
  });

  it('individual: no direction cue and no personal best', () => {
    render(
      <TrendSection
        trends={{
          WEIGHT: {
            series: [{ date: '2024-01-01', value: 96 }, { date: '2024-04-01', value: 101.5 }],
            direction: 'none',
            delta: { from: 96, to: 101.5, pct: 5.7 },
            benchmark: { kind: 'none' },
          },
        }}
        metricLabels={{ WEIGHT: 'Weight' }}
        metricUnits={{ WEIGHT: 'lb' }}
      />,
    );
    expect(screen.queryByText(/Higher is better/)).not.toBeInTheDocument();
    expect(screen.queryByText(/better/)).not.toBeInTheDocument();
    expect(screen.getByText('+5.5 lb')).toBeInTheDocument();
    expect(document.querySelector('[data-chart-metric="WEIGHT"]')?.getAttribute('aria-label')).toBe('Progress over time for Weight.');
  });
});
