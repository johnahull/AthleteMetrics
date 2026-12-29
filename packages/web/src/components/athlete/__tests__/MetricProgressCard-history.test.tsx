import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MetricProgressCard } from '../MetricProgressCard';

vi.mock('canvas-confetti', () => ({ default: vi.fn() }));
vi.mock('react-chartjs-2', () => ({ Line: () => <div /> }));
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({ getLabel: (c: string) => c, getUnit: () => 's', types: {}, formats: {} }),
}));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => ({ metrics: [] }) }));

const card = (measurements: Array<{ value: string; date: string }>) => (
  <MetricProgressCard
    metric="BODY_WEIGHT" displayName="Body Weight" units="lb" metricType="tracking" measurements={measurements}
    explanation={{ title: 'Body Weight', shortDescription: 's', whatItMeasures: 'w', whyItMatters: 'y', unitNote: '', directionOfBetter: 'higher' }}
  />
);
const rows = [{ value: '150', date: '2026-10-01' }, { value: '140', date: '2026-10-01' }];

describe('MetricProgressCard history', () => {
  it('opens from the graph by click', async () => {
    render(card(rows));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View Body Weight history' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Same daily value as the card: the highest of the day, for tracking metrics too
    expect(screen.getByTestId('history-summary')).toHaveTextContent('Current 150.00');
    expect(screen.getByTestId('current-value')).toHaveTextContent('150.00');
  });

  it('opens by keyboard', async () => {
    render(card(rows));
    screen.getByRole('button', { name: 'View Body Weight history' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('does not open from "What is this?" and has no button without results', async () => {
    const { rerender } = render(card(rows));
    await userEvent.click(screen.getByTestId('athlete-metric-learn-more'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(card([]));
    expect(screen.queryByRole('button', { name: /history/ })).not.toBeInTheDocument();
  });
});
