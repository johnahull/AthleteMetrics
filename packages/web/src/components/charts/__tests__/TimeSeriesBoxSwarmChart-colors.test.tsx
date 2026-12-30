import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import type { TrendData } from '@shared/analytics-types';
import { getAthleteColor } from '@/utils/chart-constants';
import { TimeSeriesBoxSwarmChart } from '../TimeSeriesBoxSwarmChart';

const drawn = vi.hoisted(() => ({ datasets: [] as Array<{ type: string; label: string; backgroundColor: string }> }));
vi.mock('react-chartjs-2', () => ({
  Chart: ({ data }: { data: { datasets: typeof drawn.datasets } }) => {
    drawn.datasets = data.datasets;
    return null;
  },
}));
vi.mock('@/hooks/use-metric-config', () => ({ useMetricConfig: () => ({ getMetricConfig: () => undefined }) }));

const trend = (athleteId: string, value: number) =>
  ({ athleteId, athleteName: athleteId, data: [{ date: new Date('2025-03-01'), value }] }) as unknown as TrendData;

describe('TimeSeriesBoxSwarmChart athlete colours', () => {
  it('draws each athlete in the same colour as the other charts', () => {
    render(
      <TimeSeriesBoxSwarmChart
        data={[trend('Ann', 1.1), trend('Bo', 1.2)]}
        config={{ type: 'time_series_box_swarm', title: '' } as never}
        selectedDates={['2025-03-01']}
        metric="FLY10_TIME"
      />
    );
    const points = drawn.datasets.filter((d) => d.type === 'scatter');
    expect(points.map((d) => [d.label, d.backgroundColor])).toEqual([
      ['Ann', getAthleteColor(0)],
      ['Bo', getAthleteColor(1)],
    ]);
  });
});
