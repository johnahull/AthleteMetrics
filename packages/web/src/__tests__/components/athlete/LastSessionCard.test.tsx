/**
 * LastSessionCard: the newest test day in plain sentences.
 */
process.env.TZ = 'America/Chicago';

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { LastSessionCard } from '@/components/athlete/LastSessionCard';

const LABELS: Record<string, string> = {
  FLY10_TIME: '10-Yard Fly',
  VERTICAL_JUMP: 'Vertical Jump',
  DASH_40YD: '40-Yard Dash',
  RSI: 'RSI',
};

vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({
    labels: LABELS,
    getLabel: (code: string) => LABELS[code] ?? code,
    getUnit: () => '',
    formats: {},
    types: { FLY10_TIME: 'lower_is_better', DASH_40YD: 'lower_is_better', VERTICAL_JUMP: 'higher_is_better', RSI: 'higher_is_better' },
    isLoading: false,
  }),
}));

function m(metric: string, value: number, date: string, units: string) {
  return { metric, value, date, units };
}

const measurements = [
  m('FLY10_TIME', 1.35, '2026-11-13', 's'),
  m('FLY10_TIME', 1.36, '2026-11-20', 's'),
  m('VERTICAL_JUMP', 30, '2026-11-13', 'in'),
  m('VERTICAL_JUMP', 31.5, '2026-11-20', 'in'),
  m('DASH_40YD', 5.0, '2026-11-13', 's'),
  m('DASH_40YD', 5.1, '2026-11-20', 's'),
  m('RSI', 2.1, '2026-11-20', 'ratio'),
];

describe('LastSessionCard', () => {
  it('has a heading and says the day and how many tests', () => {
    render(<LastSessionCard measurements={measurements} />);
    expect(screen.getByRole('heading', { name: 'Last session' })).toBeInTheDocument();
    expect(screen.getByTestId('last-session-summary')).toHaveTextContent('Nov 20: 4 tests.');
  });

  it('writes one plain sentence per test', () => {
    render(<LastSessionCard measurements={measurements} />);
    expect(screen.getByTestId('last-session-VERTICAL_JUMP')).toHaveTextContent('New PR in Vertical Jump: 1.5 in higher than your earlier best.');
    expect(screen.getByTestId('last-session-FLY10_TIME')).toHaveTextContent('10-Yard Fly: about the same as last test.');
    expect(screen.getByTestId('last-session-DASH_40YD')).toHaveTextContent('40-Yard Dash: 0.1 s slower than last test.');
    expect(screen.getByTestId('last-session-RSI')).toHaveTextContent('RSI: 2.1 ratio.');
  });

  it('adds the snapshot sentence when a test is lower, and the growth sentence only for youth', () => {
    const { unmount } = render(<LastSessionCard measurements={measurements} />);
    expect(screen.getByTestId('last-session-note')).toHaveTextContent('One test is one snapshot');
    expect(screen.getByTestId('last-session-note')).not.toHaveTextContent(/Growth spurts/);
    unmount();
    render(<LastSessionCard measurements={measurements} isYouth ageConfirmed />);
    expect(screen.getByTestId('last-session-note')).toHaveTextContent('Growth spurts can slow you down for a while.');
  });

  it('hides the growth sentence while the age is unconfirmed, and for 14 and older', () => {
    const { unmount } = render(<LastSessionCard measurements={measurements} isYouth />);
    expect(screen.getByTestId('last-session-note')).not.toHaveTextContent(/Growth spurts/);
    unmount();
    render(<LastSessionCard measurements={measurements} isYouth={false} ageConfirmed />);
    expect(screen.getByTestId('last-session-note')).not.toHaveTextContent(/Growth spurts/);
  });

  it('has no note when nothing is lower', () => {
    render(<LastSessionCard measurements={measurements.filter((x) => x.metric !== 'DASH_40YD')} />);
    expect(screen.queryByTestId('last-session-note')).not.toBeInTheDocument();
    expect(screen.getByTestId('last-session-summary')).toHaveTextContent('Nov 20: 3 tests.');
  });

  it('gives the PR amount against the earlier best, not the previous test day', () => {
    render(
      <LastSessionCard
        measurements={[
          m('FLY10_TIME', 1.40, '2026-11-06', 's'),
          m('FLY10_TIME', 1.60, '2026-11-13', 's'),
          m('FLY10_TIME', 1.35, '2026-11-20', 's'),
        ]}
      />
    );
    expect(screen.getByTestId('last-session-FLY10_TIME')).toHaveTextContent('New PR in 10-Yard Fly: 0.05 s faster than your earlier best.');
  });

  it('uses one directional phrase per result, for either direction', () => {
    render(
      <LastSessionCard
        measurements={[
          m('FLY10_TIME', 1.40, '2026-11-13', 's'),
          m('FLY10_TIME', 1.35, '2026-11-20', 's'),
          m('VERTICAL_JUMP', 32, '2026-11-13', 'in'),
          m('VERTICAL_JUMP', 30, '2026-11-20', 'in'),
        ]}
      />
    );
    expect(screen.getByTestId('last-session-VERTICAL_JUMP')).toHaveTextContent('Vertical Jump: 2 in lower than last test.');
    expect(screen.getByTestId('last-session-FLY10_TIME')).toHaveTextContent('New PR in 10-Yard Fly: 0.05 s faster than your earlier best.');
  });

  it('says higher than last test for a non-PR higher-is-better result', () => {
    render(
      <LastSessionCard
        measurements={[
          m('VERTICAL_JUMP', 34, '2026-11-06', 'in'),
          m('VERTICAL_JUMP', 30, '2026-11-13', 'in'),
          m('VERTICAL_JUMP', 32, '2026-11-20', 'in'),
        ]}
      />
    );
    expect(screen.getByTestId('last-session-VERTICAL_JUMP')).toHaveTextContent('Vertical Jump: 2 in higher than last test.');
  });

  it('says so when there are no results', () => {
    render(<LastSessionCard measurements={[]} />);
    expect(screen.getByTestId('last-session-empty')).toBeInTheDocument();
  });

  it('never says declining or worse', () => {
    const { container } = render(<LastSessionCard measurements={measurements} isYouth />);
    expect(container.textContent).not.toMatch(/declin|worse/i);
  });
});
