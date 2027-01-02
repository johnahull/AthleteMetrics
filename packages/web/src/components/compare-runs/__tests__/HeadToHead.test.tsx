import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { ComparisonRow } from '@shared/run-comparison';
import { localDateString } from '@/utils/sprint-runs';
import { HeadToHead } from '../HeadToHead';

const chart = vi.hoisted(() => ({ props: null as any }));
vi.mock('react-chartjs-2', () => ({ Line: (props: any) => { chart.props = props; return null; } }));
const today = localDateString();
const row = (metric: string, value: string, runId: string, source: ComparisonRow['source'] = 'device'): ComparisonRow => ({
  metric, value, date: today, isVerified: true, organizationId: 'o', importBatchId: null, notes: null,
  calculationMetadata: { runId, ...(metric === 'DASH_40YD' ? {} : { formula: 'direct_import_split', parentMetric: 'DASH_40YD' }) },
  source, runIndex: null, runAt: null, age: 15,
});

vi.mock('../AthletePicker', () => ({ AthletePicker: () => null }));
vi.mock('@/lib/run-comparison-api', () => ({
  useHeadToHead: () => ({
    data: {
      athletes: [
        { id: 'a', name: 'Ann', gender: 'Female', rows: [row('DASH_10YD', '1.700', 'a1'), row('DASH_40YD', '5.000', 'a1')] },
        { id: 'b', name: 'Bea', gender: 'Female', rows: [row('DASH_10YD', '1.900', 'b1'), row('DASH_40YD', '5.030', 'b1')] },
        { id: 'c', name: 'Cam', gender: 'Female', rows: [] },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));

const picked = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bea' }, { id: 'c', name: 'Cam' }];

describe('HeadToHead split table', () => {
  it('marks a clear winner, calls close finals too close, and names who has no run', () => {
    render(<HeadToHead organizationId="o" measure="time" view="splits" picked={picked} onPick={() => {}} />);
    const ann = within(screen.getByRole('row', { name: /Ann/ }));
    const cells = ann.getAllByRole('cell').map(c => c.textContent);
    expect(cells).toContain('1.70 ★, fastest');
    expect(cells).toContain('5.00 ≈, too close to call');
    expect(screen.getByText('No comparable run at this distance and range: Cam.')).toBeInTheDocument();
    expect(screen.getByText(/Start stance and distance/)).toBeInTheDocument();
  });

  it('asks for two athletes', () => {
    render(<HeadToHead organizationId="o" measure="time" view="splits" picked={picked.slice(0, 1)} onPick={() => {}} />);
    expect(screen.getByText('Add at least two athletes to compare.')).toBeInTheDocument();
  });
});

describe('HeadToHead charts', () => {
  const two = picked.slice(0, 2);

  it('shows segment speeds as a table too', () => {
    render(<HeadToHead organizationId="o" measure="speed" view="speed" picked={two} onPick={() => {}} />);
    const bea = within(screen.getByRole('table', { name: 'Speed by segment, mph' })).getByRole('row', { name: /Bea/ });
    expect(bea).toHaveTextContent('10.8');
  });

  it('shows the gap to the fastest athlete', () => {
    render(<HeadToHead organizationId="o" measure="time" view="gap" picked={two} onPick={() => {}} />);
    expect(screen.getByText(/Seconds against Ann/)).toBeInTheDocument();
    const bea = within(screen.getByRole('table', { name: 'Gap at each gate' })).getByRole('row', { name: /Bea/ });
    expect(bea).toHaveTextContent('-0.20');
    expect(bea).toHaveTextContent('-0.03 ≈, too close to call');
  });
});

describe('HeadToHead ghost race', () => {
  it('shows finish gaps and says it is not a real race', () => {
    render(<HeadToHead organizationId="o" measure="time" view="race" picked={picked.slice(0, 2)} onPick={() => {}} />);
    expect(screen.getByText(/not a head-to-head race/)).toBeInTheDocument();
    expect(screen.getAllByText('too close to call')).toHaveLength(2);
    expect(screen.queryByText('fastest')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });

  it('offers Play again, not Replay, for a new set of runs', () => {
    const { rerender } = render(<HeadToHead organizationId="o" measure="time" view="race" picked={picked.slice(0, 2)} onPick={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('button', { name: 'Replay' })).toBeInTheDocument();
    rerender(<HeadToHead organizationId="o" measure="time" view="race" picked={[picked[1], picked[0]]} onPick={() => {}} />);
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });
});

describe('HeadToHead seconds or mph', () => {
  const two = picked.slice(0, 2);
  const cellsOf = (name: RegExp) => within(screen.getByRole('row', { name })).getAllByRole('cell').map(c => c.textContent);

  it('shows segment speeds from the start in mph, with the same marks as in seconds', () => {
    const { rerender } = render(<HeadToHead organizationId="o" measure="time" view="splits" picked={two} onPick={() => {}} />);
    expect(screen.queryByRole('columnheader', { name: '0–10 yd' })).not.toBeInTheDocument();
    expect(cellsOf(/Bea/)).toEqual(['1.90', '5.03 ≈, too close to call', '3.13 ★, fastest']);
    rerender(<HeadToHead organizationId="o" measure="speed" view="splits" picked={two} onPick={() => {}} />);
    expect(screen.getByRole('columnheader', { name: '0–10 yd (mph)' })).toBeInTheDocument();
    expect(cellsOf(/Bea/)).toEqual(['1.90', '5.03 ≈, too close to call', '10.8', '19.6 ★, fastest']);
  });

  it('puts the faster time at the top of the segment chart in seconds, not in mph', () => {
    const { rerender } = render(<HeadToHead organizationId="o" measure="time" view="speed" picked={two} onPick={() => {}} />);
    expect(chart.props.options.scales.y.reverse).toBe(true);
    expect(screen.getByRole('table', { name: 'Time by segment, seconds' })).toBeInTheDocument();
    rerender(<HeadToHead organizationId="o" measure="speed" view="speed" picked={two} onPick={() => {}} />);
    expect(chart.props.options.scales.y.reverse).toBe(false);
  });
});

describe('HeadToHead keyboard scrolling', () => {
  it('lets the keyboard reach the scrolling area of each table', () => {
    for (const [view, name] of [['splits', 'Split times by athlete'], ['speed', 'Speed by segment, mph']] as const) {
      const { unmount } = render(<HeadToHead organizationId="o" measure="speed" view={view} picked={picked.slice(0, 2)} onPick={() => {}} />);
      expect(screen.getByRole('region', { name })).toHaveAttribute('tabindex', '0');
      unmount();
    }
  });
});
