import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { ScatterPoint } from '@shared/run-comparison';
import { FlyBoard } from '../FlyBoard';
import { ScatterView } from '../ScatterView';

const point = (id: string, ten: number): ScatterPoint => ({
  id, name: id, gender: 'Female', age: 15, ten, tenDate: '2026-12-01', fly: 1.1, flyDate: '2026-12-01', typed: false,
});
const fly = (value: string, runId: string) => ({
  metric: 'FLY10_TIME', value, date: '2026-12-01', source: 'device', runIndex: null, runAt: null, age: 15,
  calculationMetadata: { runId }, importBatchId: null, isVerified: true, organizationId: 'o', notes: null,
});

const chart = vi.hoisted(() => ({ props: null as any }));
vi.mock('react-chartjs-2', () => ({ Scatter: (props: any) => { chart.props = props; return null; } }));
vi.mock('@/lib/run-comparison-api', () => ({
  useTeamOptions: () => [['all', 'All athletes']],
  useFlyBoard: () => ({
    data: { dates: ['2026-12-01'], date: '2026-12-01', athletes: [{ id: 'a', name: 'Ann', gender: null, rows: [fly('1.100', 'r1'), fly('1.050', 'r2')] }] },
    isLoading: false, isError: false,
  }),
  useScatter: () => ({
    data: { points: Array.from({ length: 9 }, (_, i) => point(`p${i}`, 1.8 + i / 100)), missing: [{ name: 'Zed', reason: 'no fly' }] },
    isLoading: false, isError: false,
  }),
}));

describe('FlyBoard', () => {
  it('shows reps fastest first, best, average and no spread under 3 reps', () => {
    render(<FlyBoard organizationId="o" measure="time" />);
    const row = within(screen.getByRole('row', { name: /Ann/ }));
    expect(row.getAllByRole('cell').map(c => c.textContent)).toEqual(['1.051.10', '1.05', '1.08', '—under 3 reps']);
  });
});

describe('ScatterView', () => {
  it('shows no medians under 10 athletes and lists who is missing', () => {
    render(<ScatterView organizationId="o" measure="speed" />);
    expect(screen.getByText(/to see group medians/)).toBeInTheDocument();
    expect(screen.queryByText('Against the group')).not.toBeInTheDocument();
    expect(screen.getByText('Not shown (whole team or organization, any sex and age): Zed (no fly).')).toBeInTheDocument();
  });
});

describe('seconds or mph on the team views', () => {
  it('converts reps, best and average on the fly board', () => {
    render(<FlyBoard organizationId="o" measure="speed" />);
    const row = within(screen.getByRole('row', { name: /Ann/ }));
    expect(row.getAllByRole('cell').map(c => c.textContent)).toEqual(['19.518.6', '19.5', '19.0', '—under 3 reps']);
  });

  it('shows the fly column of the scatter table in the picked measure only', () => {
    const headers = () => screen.getAllByRole('columnheader').map(c => c.textContent);
    const { rerender } = render(<ScatterView organizationId="o" measure="speed" />);
    expect(headers()).toEqual(['Athlete', '0–10 (s)', 'Top mph', 'Tested']);
    rerender(<ScatterView organizationId="o" measure="time" />);
    expect(headers()).toEqual(['Athlete', '0–10 (s)', 'Fly 10 (s)', 'Tested']);
  });

  it('flips the scatter fly axis for times', () => {
    const { rerender } = render(<ScatterView organizationId="o" measure="speed" />);
    expect(chart.props.options.scales.y.reverse).toBe(false);
    rerender(<ScatterView organizationId="o" measure="time" />);
    expect(chart.props.options.scales.y.reverse).toBe(true);
    expect(chart.props.data.datasets[0].data[0].y).toBe(1.1);
  });
});
