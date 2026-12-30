import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MetricsSelector } from '../MetricsSelector';

vi.mock('@/hooks/use-available-metrics', () => ({
  useAvailableMetrics: () => ({
    metrics: ['FLY10_TIME', 'TOP_SPEED', 'VERTICAL_JUMP'].map((code) => ({
      code, label: code, unit: '', metricType: 'higher_is_better',
    })),
  }),
}));

const renderWith = (primary: string) =>
  render(
    <MetricsSelector
      metrics={{ primary, additional: [] }}
      onMetricsChange={() => {}}
      metricsAvailability={{ FLY10_TIME: 1, TOP_SPEED: 1, VERTICAL_JUMP: 1 }}
    />,
  );
const box = (code: string) => screen.getByRole('checkbox', { name: new RegExp(code) });

describe('MetricsSelector mutual exclusion', () => {
  it.each([
    ['FLY10_TIME', 'TOP_SPEED'],
    ['TOP_SPEED', 'FLY10_TIME'],
  ])('with %s selected, %s cannot be added', (primary, excluded) => {
    renderWith(primary);
    expect(box(excluded)).toBeDisabled();
    expect(box('VERTICAL_JUMP')).toBeEnabled();
  });

  it('allows both speed metrics when neither is selected', () => {
    renderWith('VERTICAL_JUMP');
    expect(box('FLY10_TIME')).toBeEnabled();
    expect(box('TOP_SPEED')).toBeEnabled();
  });
});
