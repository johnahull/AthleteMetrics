import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MetricHistoryDialog } from '../MetricHistoryDialog';
import { GROWTH_NOTE, SNAPSHOT_NOTE } from '@/utils/athlete-dashboard-utils';

vi.mock('react-chartjs-2', () => ({
  // Stand-in for the canvas: one button per point, wired to the real onClick
  Line: ({ data, options }: any) => (
    <div>
      <span data-testid="min-unit">{options.scales.x.time.minUnit}</span>
      {data.datasets[0].data.map((p: any, i: number) => (
        <button key={i} onClick={() => options.onClick({}, [{ index: i }])}>point {i}</button>
      ))}
    </div>
  ),
}));

const LABELS: Record<string, string> = { FLY10_TIME: '10-Yard Fly', VERTICAL_JUMP: 'Vertical Jump', BODY_WEIGHT: 'Body Weight', MILE_RUN: 'Mile Run' };
const TYPES: Record<string, string> = { FLY10_TIME: 'lower_is_better', VERTICAL_JUMP: 'higher_is_better', BODY_WEIGHT: 'tracking', MILE_RUN: 'lower_is_better' };
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({
    getLabel: (c: string) => LABELS[c] ?? c,
    getUnit: (c: string) => (c === 'VERTICAL_JUMP' ? 'in' : c === 'BODY_WEIGHT' ? 'lb' : 's'),
    types: TYPES,
    formats: { MILE_RUN: { unit: 's', displayFormat: 'duration', decimalPrecision: 0 } },
  }),
}));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => ({ metrics: [] }) }));

const row = (date: string, value: string, extra: Record<string, unknown> = {}) => ({
  id: `${date}-${value}`, metric: 'FLY10_TIME', date, value, units: 's', ...extra,
});

const FLY = [
  row('2026-09-01', '1.15'),
  row('2026-10-12', '1.05', { notes: 'Felt fast', eventNameSnapshot: 'Fall Combine', flyInDistance: '20' }),
  row('2026-10-12', '1.09', { notes: 'Imported from a.csv' }),
  row('2026-11-14', '1.12'),
];

function open(props: Partial<React.ComponentProps<typeof MetricHistoryDialog>> = {}) {
  return render(
    <MetricHistoryDialog
      open onOpenChange={() => {}}
      metric="FLY10_TIME" displayName="10-Yard Fly" units="s" metricType="lower_is_better"
      measurements={FLY} currentValue={1.12} prValue={1.05}
      {...props}
    />,
  );
}
const day = () => screen.getByTestId('history-day');

describe('MetricHistoryDialog', () => {
  it('shows direction, current value and PR, with the newest day selected', () => {
    open();
    expect(screen.getByTestId('history-summary')).toHaveTextContent('Current 1.12 s');
    expect(screen.getByTestId('history-summary')).toHaveTextContent('Personal record (PR) 1.05 s (Oct 12, 2026)');
    expect(screen.getByText('Lower is better')).toBeInTheDocument();
    expect(day()).toHaveTextContent('Nov 14, 2026');
    expect(day()).toHaveTextContent('0.07 s slower than Oct 12, 2026');
    expect(day()).toHaveTextContent(SNAPSHOT_NOTE);
    expect(day()).not.toHaveTextContent(GROWTH_NOTE);
  });

  it('takes the unit from the rows when the metric list has none', () => {
    open({ units: '' });
    expect(day()).toHaveTextContent('0.07 s slower than');
    expect(screen.getByTestId('history-summary')).toHaveTextContent('Current 1.12 s');
  });

  it('adds the growth note on a lower result for youth', () => {
    open({ showGrowthNote: true });
    expect(day()).toHaveTextContent(GROWTH_NOTE);
  });

  it('selects a day from a chart point and from previous / next', () => {
    open();
    fireEvent.click(screen.getByText('point 1'));
    expect(day()).toHaveTextContent('Oct 12, 2026');
    expect(day()).toHaveTextContent('Fall Combine');
    expect(day()).toHaveTextContent('Best of 2');
    expect(day()).toHaveTextContent('Felt fast');
    expect(day()).not.toHaveTextContent('Imported from');
    expect(day()).toHaveTextContent('20yd run-in');
    expect(day()).toHaveTextContent('0.1 s faster than Sep 1, 2026');
    fireEvent.click(screen.getByRole('button', { name: 'Previous test day' }));
    expect(day()).toHaveTextContent('Sep 1, 2026');
    // aria-disabled, so the focused button does not lose focus at the end
    const previous = screen.getByRole('button', { name: 'Previous test day' });
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(previous);
    expect(day()).toHaveTextContent('Sep 1, 2026');
    fireEvent.click(screen.getByRole('button', { name: 'Next test day' }));
    expect(day()).toHaveTextContent('Oct 12, 2026');
  });

  it('never ticks the time axis finer than a day', () => {
    open({ measurements: [row('2026-10-12', '1.05')] });
    expect(screen.getByTestId('min-unit')).toHaveTextContent('day');
  });

  it('dates the PR like the card: its own date, else the newest day with that value', () => {
    const tied = [row('2026-09-01', '1.05'), row('2026-10-01', '1.05'), row('2026-11-01', '1.10')];
    const { unmount } = open({ measurements: tied });
    expect(screen.getByTestId('history-summary')).toHaveTextContent('(Oct 1, 2026)');
    unmount();
    open({ measurements: tied, prDate: '2026-09-01' });
    expect(screen.getByTestId('history-summary')).toHaveTextContent('(Sep 1, 2026)');
  });

  it('announces the selected day, and marks its table rows', () => {
    open();
    expect(screen.getByRole('status')).toHaveTextContent('Nov 14, 2026. 1.12 s. 0.07 s slower than Oct 12, 2026');
    expect(within(screen.getByRole('table')).getAllByRole('row').filter((r) => r.getAttribute('aria-current') === 'date')).toHaveLength(1);
  });

  it('lists every attempt and marks the PR once', () => {
    open();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(1 + FLY.length);
    expect(within(table).getAllByLabelText('Personal record')).toHaveLength(1);
  });

  it('labels a calculated fly and leaves it out of the attempt count', () => {
    open({ measurements: [row('2026-10-12', '1.05'), row('2026-10-12', '1.02', { calculationMetadata: { derivedFrom: 'DASH_30YD' } })] });
    expect(day()).toHaveTextContent('Calculated');
    expect(day()).not.toHaveTextContent('Best of');
  });

  it('does not call a timed run the best when a calculated fly beat it', () => {
    open({ measurements: [row('2026-10-12', '1.05'), row('2026-10-12', '1.09'), row('2026-10-12', '1.02', { calculationMetadata: { derivedFrom: 'DASH_30YD' } })] });
    expect(day()).not.toHaveTextContent('Best of');
    expect(day()).toHaveTextContent('Best timed attempt 1.05 s');
  });

  it('shows reps and load for a paired input', () => {
    open({ measurements: [row('2026-10-12', '253', { isCalculated: true, calculationMetadata: { sourceValues: { load: 225, reps: 5 } } })] });
    expect(day()).toHaveTextContent('5 reps @ 225');
  });

  it('lists other metrics tested that day, collapsed after six', () => {
    const others = Array.from({ length: 8 }, (_, i) => ({ metric: `CUSTOM_${i}`, value: '1', date: '2026-11-14', units: 's' }));
    open({ allMeasurements: [...FLY, ...others] });
    expect(day()).toHaveTextContent('Also tested this day');
    expect(day()).not.toHaveTextContent('CUSTOM_7');
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8' }));
    expect(day()).toHaveTextContent('CUSTOM_7');
  });

  it('keeps tracking metrics neutral', () => {
    open({
      metric: 'BODY_WEIGHT', displayName: 'Body Weight', units: 'lb', metricType: 'tracking', prValue: null, currentValue: 140,
      measurements: [{ metric: 'BODY_WEIGHT', date: '2026-10-01', value: '150' }, { metric: 'BODY_WEIGHT', date: '2026-11-01', value: '140' }],
    });
    expect(screen.queryByText(/Personal record/)).not.toBeInTheDocument();
    expect(day()).not.toHaveTextContent('than');
    expect(day()).not.toHaveTextContent(SNAPSHOT_NOTE);
  });

  it('formats a duration metric as m:ss', () => {
    open({
      metric: 'MILE_RUN', displayName: 'Mile Run', currentValue: 390, prValue: 390,
      measurements: [{ metric: 'MILE_RUN', date: '2026-10-01', value: '390' }],
    });
    expect(screen.getByTestId('history-summary')).toHaveTextContent('Current 6:30');
    expect(day()).not.toHaveTextContent('than');
  });

  it('says when results are cut off and shows organizations when there are several', () => {
    const many = Array.from({ length: 1000 }, () => ({ metric: 'VERTICAL_JUMP', date: '2026-01-01', value: '20' }));
    open({
      allMeasurements: many,
      measurements: [row('2026-10-01', '1.1', { organizationName: 'North' }), row('2026-10-02', '1.2', { organizationName: 'South' })],
    });
    expect(screen.getByText('Some older results may not be shown')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('South')).toBeInTheDocument();
  });
});

describe('MetricHistoryDialog: 10/5 sets', () => {
  const hop = (metric: string, value: string, units: string, runId?: string) => ({
    id: `${metric}-${value}`, metric, value, units, date: '2026-10-12',
    calculationMetadata: runId ? { runId } : null,
  });
  const rows = [
    hop('RSI_105', '1.74', 'ratio', 'a'), hop('RSI_105', '1.90', 'ratio', 'b'), hop('RSI_105', '1.50', 'ratio'),
    hop('RSI_105_HEIGHT', '15.4', 'in', 'a'), hop('RSI_105_HEIGHT', '17.1', 'in', 'b'),
    hop('RSI_105_GCT', '0.22', 's', 'a'),
  ];

  it('shows each attempt with its own partners only', () => {
    open({
      metric: 'RSI_105', displayName: 'RSI 10/5', units: 'ratio', metricType: 'higher_is_better',
      measurements: rows.filter((r) => r.metric === 'RSI_105'), allMeasurements: rows, currentValue: 1.9, prValue: 1.9,
    });
    const items = within(screen.getByRole('list', { name: 'Attempts' })).getAllByRole('listitem').map((li) => li.textContent);
    const of = (value: string) => items.find((t) => t!.startsWith(value))!;
    expect(of('1.74')).toMatch(/height 15\.4.* · contact 0\.22/);
    expect(of('1.90')).toContain('height 17.1');
    expect(of('1.90')).not.toContain('contact');
    expect(of('1.50')).not.toContain('height');
  });
});
