/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, renderHook } from '@testing-library/react';
import type { TrendData } from '@shared/analytics-types';
import { BoxPlotChart } from '../BoxPlotChart';
import { GroupSelector } from '../../analytics/GroupSelector';
import { getGroupColor } from '@/utils/chart-colors';
import { LineChart } from '../LineChart';
import { MultiLineChart } from '../MultiLineChart';
import { usePerformanceAthleteSelector } from '@/hooks/usePerformanceAthleteSelector';
import { getAthleteColor, getAthleteColorIndexes } from '@/utils/chart-constants';

vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({ getLabel: (code: string) => code }),
}));
vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => false,
  useResponsive: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  default: () => false,
}));

// The real hooks never settle under test with these props (the existing MultiLineChart test mocks them too)
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: (value: unknown) => value }));
vi.mock('@/hooks/useAthleteSelection', () => ({
  useAthleteSelection: () => ({ athleteToggles: { Bo: true, Cy: true } }),
}));

vi.mock('@/hooks/useContextualLabels', () => ({
  useContextualLabels: () => ({ athletes: 'Athletes', teams: 'Teams' }),
}));

vi.mock('react-chartjs-2', () => ({
  Chart: ({ data }: any) => (
    <div>
      {data.datasets.map((d: any, i: number) => (
        <div key={i} data-testid="group-set" data-color={d.borderColor} />
      ))}
    </div>
  ),
  Line: ({ data }: any) => (
    <div>
      {data.datasets.map((d: any, i: number) => (
        <div key={i} data-testid="line" data-label={d.label} style={{ backgroundColor: d.borderColor }} />
      ))}
    </div>
  ),
}));

// Stable references, as the real hook returns
vi.mock('@/hooks/use-metric-config', () => {
  const metricConfig = { getMetricConfig: () => null, isLoaded: true };
  return { useMetricConfig: () => metricConfig };
});

// Performance order (Cy, Bo, Al) is the reverse of data order.
const trends = ['Al', 'Bo', 'Cy'].flatMap((name, i) =>
  ['VERTICAL_JUMP', 'RSI'].map(metric => ({
    athleteId: name,
    athleteName: name,
    metric,
    data: [{ date: new Date(2024, 0, 1), value: 10 + i }],
  }))
) as unknown as TrendData[];
const oneMetric = trends.filter(t => t.metric === 'VERTICAL_JUMP');
const config = { type: 'line_chart' as const, title: 'T', showLegend: true, showTooltips: true, responsive: true };

const color = (el: Element) => (el as HTMLElement).style.backgroundColor;
const lineColor = (name: string) =>
  color(screen.getAllByTestId('line').find(el => el.dataset.label!.startsWith(name))!);
const dotColor = (name: string) => color(screen.getByText(name, { selector: 'label' }).previousElementSibling!);

describe('getAthleteColorIndexes', () => {
  it('gives shown athletes the first colours in data order, then the hidden ones', () => {
    const indexes = getAthleteColorIndexes(['a', 'b', 'a', 'c'], ['c', 'b']);
    expect(Object.fromEntries(indexes)).toEqual({ b: 0, c: 1, a: 2 });
  });
});

describe('athlete colour dots match chart lines', () => {
  it('LineChart', () => {
    render(<LineChart data={oneMetric} config={config} maxAthletes={2} />);
    fireEvent.click(screen.getByRole('button', { name: /Select Athletes/ }));
    for (const name of ['Bo', 'Cy']) expect(dotColor(name)).toBe(lineColor(name));
    expect(dotColor('Al')).not.toBe(lineColor('Bo'));
  });

  it('MultiLineChart, with the first athlete deselected', () => {
    const selected = ['Bo', 'Cy'];
    render(<MultiLineChart data={trends} config={config} selectedAthleteIds={selected} />);
    fireEvent.click(screen.getByRole('button', { name: /Select Athletes/ }));
    for (const name of ['Bo', 'Cy']) expect(dotColor(name)).toBe(lineColor(name));
  });

  it('selector badges use the same mapping as the charts', () => {
    const { result } = renderHook(() =>
      usePerformanceAthleteSelector({
        data: trends,
        selectedAthleteIds: ['Cy', 'Bo'],
        onSelectionChange: () => {},
        metric: 'VERTICAL_JUMP',
      })
    );
    expect(result.current.athleteColorMap.get('Bo')).toBe(getAthleteColor(0));
    expect(result.current.athleteColorMap.get('Cy')).toBe(getAthleteColor(1));
  });
});

describe('group colours', () => {
  const groups = ['A', 'B'].map((name, i) => ({
    id: name,
    name,
    type: 'custom' as const,
    memberIds: [name],
    color: ['#6366F1', '#14B8A6'][i],
  }));

  it('BoxPlotChart draws each group in its own colour', () => {
    const data = groups.map(g => ({
      athleteId: `group-${g.id}`,
      athleteName: g.name,
      metric: 'VERTICAL_JUMP',
      value: 10,
      additionalData: { groupStats: { min: 8, max: 12, mean: 10, median: 10, stdDev: 1, count: 3 } },
    }));
    render(<BoxPlotChart data={data as any} config={config as any} selectedGroups={groups} />);
    const colors = screen.getAllByTestId('group-set').map(el => el.dataset.color);
    for (const group of groups) expect(colors).toContain(group.color);
  });

  it('GroupSelector gives a new group the first unused colour', () => {
    const onChange = vi.fn();
    render(
      <GroupSelector
        organizationId="org"
        athletes={[{ id: '1', name: 'Al', team: 'Reds' }]}
        selectedGroups={[{ ...groups[0], color: getGroupColor(1) }]}
        onGroupSelectionChange={onChange}
      />
    );
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange.mock.calls[0][0][1].color).toBe(getGroupColor(0));
  });
});
