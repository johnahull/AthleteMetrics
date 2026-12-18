/**
 * FourWeekRecapCard: best per test in the last 4 weeks vs the 4 weeks before, in plain sentences.
 */
process.env.TZ = 'America/Chicago';

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FourWeekRecapCard } from '@/components/athlete/FourWeekRecapCard';
import { GROWTH_NOTE, SNAPSHOT_NOTE } from '@/utils/athlete-dashboard-utils';

const LABELS: Record<string, string> = {
  FLY10_TIME: '10-Yard Fly',
  VERTICAL_JUMP: 'Vertical Jump',
  AGILITY_5105: '5-10-5 Agility',
};

vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({
    labels: LABELS,
    getLabel: (code: string) => LABELS[code] ?? code,
    getUnit: () => '',
    formats: {},
    types: { FLY10_TIME: 'lower_is_better', AGILITY_5105: 'lower_is_better', VERTICAL_JUMP: 'higher_is_better' },
    isLoading: false,
  }),
}));

function m(metric: string, value: number, date: string, units: string) {
  return { metric, value, date, units };
}

const today = '2026-12-03';
const measurements = [
  m('FLY10_TIME', 1.30, '2026-11-06', 's'),
  m('FLY10_TIME', 1.32, '2026-11-27', 's'),
  m('VERTICAL_JUMP', 29.8, '2026-11-20', 'in'),
  m('AGILITY_5105', 5.0, '2026-12-03', 's'),
  m('FLY10_TIME', 1.40, '2026-11-05', 's'),
  m('VERTICAL_JUMP', 30.0, '2026-10-09', 'in'),
  m('AGILITY_5105', 4.7, '2026-10-20', 's'),
  m('FLY10_TIME', 1.35, '2026-09-01', 's'),
];

describe('FourWeekRecapCard', () => {
  it('has a heading and summarizes the last 4 weeks', () => {
    render(<FourWeekRecapCard measurements={measurements} today={today} />);
    expect(screen.getByRole('heading', { name: 'Last 4 weeks' })).toBeInTheDocument();
    expect(screen.getByTestId('four-week-recap-summary')).toHaveTextContent('You tested on 4 days. 1 new PR.');
    expect(screen.getByTestId('four-week-recap-compare')).toHaveTextContent(
      'Compared with the 4 weeks before: 1 better, 1 about the same, 1 lower.',
    );
    expect(screen.getByTestId('four-week-recap-biggest-gain')).toHaveTextContent('Biggest gain: 10-Yard Fly (0.1 s faster).');
  });

  it('puts the one-snapshot note under a lower count, with the growth note only for a confirmed youth', () => {
    const { rerender } = render(<FourWeekRecapCard measurements={measurements} today={today} />);
    expect(screen.getByTestId('four-week-recap-note')).toHaveTextContent(SNAPSHOT_NOTE);
    expect(screen.getByTestId('four-week-recap-note')).not.toHaveTextContent(GROWTH_NOTE);

    rerender(<FourWeekRecapCard measurements={measurements} today={today} isYouth />);
    expect(screen.getByTestId('four-week-recap-note')).not.toHaveTextContent(GROWTH_NOTE);

    rerender(<FourWeekRecapCard measurements={measurements} today={today} isYouth ageConfirmed />);
    expect(screen.getByTestId('four-week-recap-note')).toHaveTextContent(`${SNAPSHOT_NOTE} ${GROWTH_NOTE}`);
  });

  it('has no note when nothing is lower', () => {
    render(<FourWeekRecapCard measurements={[m('FLY10_TIME', 1.3, '2026-11-27', 's')]} today={today} />);
    expect(screen.queryByTestId('four-week-recap-note')).not.toBeInTheDocument();
  });

  it('leaves zero buckets out of the comparison sentence', () => {
    render(
      <FourWeekRecapCard
        measurements={[m('FLY10_TIME', 1.30, '2026-11-27', 's'), m('FLY10_TIME', 1.40, '2026-11-05', 's')]}
        today={today}
      />,
    );
    expect(screen.getByTestId('four-week-recap-compare')).toHaveTextContent(
      /^Compared with the 4 weeks before: 1 better\.$/,
    );
  });

  it('says when there is nothing earlier to compare with', () => {
    render(<FourWeekRecapCard measurements={[m('FLY10_TIME', 1.3, '2026-11-27', 's')]} today={today} />);
    expect(screen.getByTestId('four-week-recap-compare')).toHaveTextContent('No tests in the 4 weeks before to compare with.');
    expect(screen.queryByTestId('four-week-recap-biggest-gain')).not.toBeInTheDocument();
  });

  it('shows an empty state when nothing was tested in the last 4 weeks', () => {
    render(<FourWeekRecapCard measurements={[m('FLY10_TIME', 1.3, '2026-10-01', 's')]} today={today} />);
    expect(screen.getByTestId('four-week-recap-empty')).toHaveTextContent('No tests in the last 4 weeks.');
  });
});
