import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FlyingRunsCard } from '../FlyingRunsCard';
import type { FlyRunSourceRow } from '@/utils/fly-run-rows';
import type { FlyRunMeasurement } from '@shared/report-sprint-runs-types';

/** A live page's measurement row; device rows carry an import source and a run id */
function m(o: {
  metric: string;
  value: number;
  date: string;
  runId?: string;
  source?: 'device' | 'photo' | 'manual';
  verified?: boolean;
  derived?: boolean;
}): FlyRunSourceRow {
  const source = o.source ?? 'device';
  return {
    metric: o.metric,
    value: String(o.value),
    date: o.date,
    isVerified: o.verified ?? true,
    organizationId: 'org-1',
    importBatchId: source === 'device' ? 'batch-1' : null,
    importSource: source === 'device' ? 'dashr_csv' : null,
    notes: source === 'photo' ? 'OCR Import from photo' : null,
    calculationMetadata:
      source === 'device'
        ? ({ formula: 'direct_import', runId: o.runId, ...(o.derived ? { derivedFrom: 'DASH_40YD' } : {}) } as FlyRunSourceRow['calculationMetadata'])
        : null,
  };
}

/** Mockup D2 sessions: Dec 2 (a zone from 10, two 30 yd flies), Nov 18 (two zones from 5), Sep 30 (a zone from 20) */
const DEC2 = [
  m({ metric: 'FLY10_TIME_RI10', value: 1.1, date: '2026-12-02', runId: 'z1' }),
  m({ metric: 'FLY10_TIME', value: 1.02, date: '2026-12-02', runId: 'z1' }),
  m({ metric: 'FLY10_TIME_RI30', value: 0.99, date: '2026-12-02', runId: 'f1' }),
  m({ metric: 'FLY10_TIME_RI30', value: 1.01, date: '2026-12-02', runId: 'f2' }),
];
const NOV18 = [
  m({ metric: 'FLY10_TIME_RI5', value: 1.14, date: '2026-11-18', runId: 'z2' }),
  m({ metric: 'FLY10_TIME_RI15', value: 1.05, date: '2026-11-18', runId: 'z2' }),
  m({ metric: 'FLY10_TIME_RI5', value: 1.13, date: '2026-11-18', runId: 'z3' }),
  m({ metric: 'FLY10_TIME_RI15', value: 1.06, date: '2026-11-18', runId: 'z3' }),
];
// Older than 12 months before the faked today
const SEP30 = [
  m({ metric: 'FLY10_TIME', value: 1.03, date: '2025-09-30', runId: 'z4' }),
  m({ metric: 'FLY10_TIME_RI30', value: 1.0, date: '2025-09-30', runId: 'z4' }),
];
const METERS = [m({ metric: 'FLY10M_TIME', value: 1.2, date: '2026-12-01', runId: 'mm' })];
const ALL = [...DEC2, ...NOV18, ...SEP30];

const KEY = 'athletemetrics:card-collapsed:flying-runs';

const tile = (label: string) => screen.getByRole('group', { name: label });
const historyRows = () => within(screen.getByRole('table', { name: 'Fly drill history' })).getAllByRole('row').slice(1);

describe('FlyingRunsCard', () => {
  // Per test: vitest.setup.ts restores real timers after every test, so a beforeAll fake clock covered only the first
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 5, 12, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renders nothing when the athlete has no fly drills', () => {
    const { container } = render(
      <FlyingRunsCard measurements={[{ ...m({ metric: 'DASH_40YD', value: 5.5, date: '2026-12-02' }) }]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('drops unverified rows and flies derived from dash gates', () => {
    const { container } = render(
      <FlyingRunsCard
        measurements={[
          m({ metric: 'FLY10_TIME', value: 1.0, date: '2026-12-02', verified: false }),
          m({ metric: 'FLY10_TIME', value: 1.0, date: '2026-12-02', runId: 'd', derived: true }),
        ]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a tile per run-in: mph first, seconds, trend in mph and the PR date', () => {
    render(<FlyingRunsCard measurements={ALL} />);
    expect(screen.getByRole('heading', { name: 'Flying runs' })).toBeInTheDocument();
    expect(screen.getByText('Max velocity')).toBeInTheDocument();
    for (const label of ['5 yd run-in', '10 yd run-in', '15 yd run-in', '20 yd run-in', '30 yd run-in']) {
      expect(tile(label)).toBeInTheDocument();
    }
    const t30 = tile('30 yd run-in');
    expect(within(t30).getByText('20.7 mph')).toBeInTheDocument();
    expect(within(t30).getByText('0.99 s')).toBeInTheDocument();
    // 0.99 s on Dec 2 against 1.00 s on Sep 30, 2025
    expect(within(t30).getByText('+0.2 mph')).toBeInTheDocument();
    expect(within(t30).getByText('PR Dec 2, 2026')).toBeInTheDocument();
    // One date only: no trend, announced in words
    expect(within(tile('5 yd run-in')).getByText('–')).toBeInTheDocument();
    expect(within(tile('5 yd run-in')).getByText('No trend yet')).toBeInTheDocument();
  });

  it('shows a dash, not +0.0, for a trend that rounds to zero', () => {
    render(
      <FlyingRunsCard
        measurements={[
          m({ metric: 'FLY10_TIME_RI10', value: 1.1, date: '2026-10-01', runId: 'a' }),
          m({ metric: 'FLY10_TIME_RI10', value: 1.099, date: '2026-12-01', runId: 'b' }),
        ]}
      />,
    );
    const t = tile('10 yd run-in');
    expect(within(t).queryByText(/0\.0 mph/)).not.toBeInTheDocument();
    expect(within(t).getByText('–')).toBeInTheDocument();
    expect(within(t).getByText('No change')).toBeInTheDocument();
  });

  it('groups the history by session with a summary line, reps labelled by their fly, never numbered', () => {
    render(<FlyingRunsCard measurements={ALL} />);
    expect(screen.getByRole('heading', { name: 'Fly drill history' })).toBeInTheDocument();
    for (const name of ['Date', 'Fly', '0–10', '10–20', '20–30', '30–40', 'Top 10 yd mph', 'Other run-in']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    const rows = historyRows();
    // Dec 2: summary + 3 reps; Nov 18: summary + 2 reps (Sep 30, 2025 is out of the default 12 months)
    expect(rows).toHaveLength(7);
    expect(within(rows[0]).getByText('Dec 2, 2026')).toBeInTheDocument();
    expect(within(rows[0]).getByText('3 reps · best 20.7 mph · lowest 20.1 mph · lowest is 97% of best')).toBeInTheDocument();
    expect(within(rows[1]).getByText('20 yd zone · from 10')).toBeInTheDocument();
    expect(within(rows[1]).getByText('1.10')).toBeInTheDocument();
    expect(within(rows[1]).getByText('1.02')).toBeInTheDocument();
    expect(within(rows[2]).getByText('10 yd fly · from 30')).toBeInTheDocument();
    // Grouped reps carry their date for screen readers: the summary row and its 3 reps
    expect(screen.getAllByRole('rowheader', { name: 'Dec 2, 2026' })).toHaveLength(4);
    expect(screen.queryByText(/Rep \d/)).not.toBeInTheDocument();
    // Fly cells are tinted; the 0-10 column is always a dash
    expect(rows[1].querySelectorAll('[data-fly="true"]')).toHaveLength(2);
    expect(rows[1].querySelector('[data-column="0-10"]')).toHaveTextContent('–');
  });

  it('lists the 5 and 15 yd run-in legs under Other run-in, one per line', () => {
    render(<FlyingRunsCard measurements={ALL} />);
    const rows = historyRows();
    expect(within(rows[4]).getByText('2 reps · best 19.5 mph · lowest 19.3 mph · lowest is 99% of best')).toBeInTheDocument();
    const other = rows[5].querySelector('[data-column="other"]')!;
    expect(within(other as HTMLElement).getByText('5–15 yd · 1.14')).toBeInTheDocument();
    expect(within(other as HTMLElement).getByText('15–25 yd · 1.05')).toBeInTheDocument();
    expect(other).toHaveAttribute('data-fly', 'true');
  });

  it('shows a one-rep session as a single row, and manual and photo flies as their own sessions with their source', () => {
    render(
      <FlyingRunsCard
        measurements={[
          m({ metric: 'FLY10_TIME_RI10', value: 1.12, date: '2026-10-09', runId: 'o' }),
          m({ metric: 'FLY10_TIME_RI10', value: 1.15, date: '2026-10-09', source: 'manual' }),
          m({ metric: 'FLY10_TIME_RI15', value: 1.06, date: '2026-10-09', source: 'photo' }),
        ]}
      />,
    );
    const rows = historyRows();
    expect(rows).toHaveLength(3);
    expect(screen.queryByText(/reps ·/)).not.toBeInTheDocument();
    for (const row of rows) expect(within(row).getByText('Oct 9, 2026')).toBeInTheDocument();
    expect(screen.getByText('Manual entry')).toBeInTheDocument();
    expect(screen.getByText('Photo')).toBeInTheDocument();
  });

  it('range-filters only the history and offers all time when the range is empty', async () => {
    const user = userEvent.setup();
    render(<FlyingRunsCard measurements={SEP30} />);
    expect(screen.getByText('No runs in the last 12 months')).toBeInTheDocument();
    // Tiles still use every row
    expect(tile('20 yd run-in')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all time' }));
    expect(historyRows()).toHaveLength(1);
    expect(within(historyRows()[0]).getByText('Sep 30, 2025')).toBeInTheDocument();
  });

  it('shows a row dated exactly on the range boundary, not the day before', async () => {
    const user = userEvent.setup();
    render(
      <FlyingRunsCard
        measurements={[
          m({ metric: 'FLY10_TIME', value: 1.02, date: '2025-12-05', runId: 'in12' }),
          m({ metric: 'FLY10_TIME', value: 1.03, date: '2025-12-04', runId: 'out12' }),
          m({ metric: 'FLY10_TIME', value: 1.04, date: '2026-06-05', runId: 'in6' }),
          m({ metric: 'FLY10_TIME', value: 1.05, date: '2026-06-04', runId: 'out6' }),
        ]}
      />,
    );
    const dates = () => historyRows().map(r => within(r).getByRole('rowheader').textContent);
    expect(dates()).toEqual(['Jun 5, 2026', 'Jun 4, 2026', 'Dec 5, 2025']);
    await user.click(screen.getByRole('radio', { name: 'Last 6 months' }));
    expect(dates()).toEqual(['Jun 5, 2026']);
  });

  it('offers yards/meters only when both units have flies; Meters shows the 10 m fly', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<FlyingRunsCard measurements={DEC2} />);
    expect(screen.queryByRole('radio', { name: 'Meters' })).not.toBeInTheDocument();

    rerender(<FlyingRunsCard measurements={[...DEC2, ...METERS]} />);
    // Yards has the newest flies
    expect(tile('30 yd run-in')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Meters' }));
    const t = tile('10 m fly');
    expect(within(t).getByText('18.6 mph')).toBeInTheDocument();
    expect(within(t).getByText('1.20 s')).toBeInTheDocument();
    expect(within(t).getByText('PR Dec 1, 2026')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '30 yd run-in' })).not.toBeInTheDocument();
    expect(within(historyRows()[0]).getByText('10 m fly · 1.20 s')).toBeInTheDocument();
    // Meters history: Date, Fly and Top 10 m mph only
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Date', 'Fly', 'Top 10 m mph']);
    expect(historyRows()[0].querySelectorAll('[data-column]')).toHaveLength(0);
    expect(within(historyRows()[0]).getAllByRole('cell')).toHaveLength(2);
  });

  describe('collapse', () => {
    it('is a real button that hides tiles and history and shows the headline', async () => {
      const user = userEvent.setup();
      render(<FlyingRunsCard measurements={ALL} />);
      const toggle = screen.getByRole('button', { name: 'Flying runs' });
      expect(screen.getByRole('heading', { name: 'Flying runs' })).toContainElement(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: '30 yd run-in' })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Time range' })).not.toBeInTheDocument();
      // Every rep, though the default range hides Sep 30, 2025
      expect(screen.getByText('Best 20.7 mph · 6 reps (all time)')).toBeInTheDocument();
    });

    it('remembers the collapsed state', () => {
      window.localStorage.setItem(KEY, 'collapsed');
      render(<FlyingRunsCard measurements={DEC2} />);
      expect(screen.getByRole('button', { name: 'Flying runs' })).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('stores the choice when toggled', async () => {
      const user = userEvent.setup();
      render(<FlyingRunsCard measurements={DEC2} />);
      await user.click(screen.getByRole('button', { name: 'Flying runs' }));
      expect(window.localStorage.getItem(KEY)).toBe('collapsed');
    });
  });

  describe('reportMode', () => {
    const asReport = (rows: FlyRunSourceRow[], source?: FlyRunMeasurement['source']): FlyRunMeasurement[] =>
      rows.map(r => ({
        metric: r.metric,
        value: r.value,
        date: r.date,
        isVerified: r.isVerified,
        organizationId: r.organizationId,
        importBatchId: r.importBatchId,
        runId: r.calculationMetadata?.runId ?? null,
        source: source ?? 'device',
      }));

    it('shows tiles only: no history, no controls, never collapsed', () => {
      window.localStorage.setItem(KEY, 'collapsed');
      const { container } = render(<FlyingRunsCard reportMode flyRows={asReport([...ALL, ...METERS])} />);
      expect(tile('30 yd run-in')).toBeInTheDocument();
      expect(tile('10 m fly')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(screen.queryByText('Fly drill history')).not.toBeInTheDocument();
      expect(screen.queryByText(/Other run-in/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      const keys = [...container.querySelectorAll('[data-report-chart]')].map(e => e.getAttribute('data-report-chart'));
      expect(keys).toEqual(['flyRuns:YD:tiles', 'flyRuns:M:tiles']);
      const titles = [...container.querySelectorAll('[data-report-chart-title]')].map(e => e.getAttribute('data-report-chart-title'));
      expect(titles).toEqual(['Flying runs — Yards', 'Flying runs — Meters']);
    });

    it('counts typed-in (manual) flies alongside photo flies', () => {
      render(
        <FlyingRunsCard
          reportMode
          flyRows={[
            ...asReport([m({ metric: 'FLY10_TIME', value: 0.9, date: '2026-12-02' })], 'manual'),
            ...asReport([m({ metric: 'FLY10_TIME', value: 1.02, date: '2026-12-02' })], 'photo'),
          ]}
        />,
      );
      // The typed-in 0.90 s is the best
      expect(within(tile('20 yd run-in')).getByText('0.90 s')).toBeInTheDocument();
      expect(screen.queryByText('1.02 s')).not.toBeInTheDocument();
    });

    it('shows tiles for a report whose only fly rows are typed in, still without history', () => {
      render(<FlyingRunsCard reportMode flyRows={asReport([m({ metric: 'FLY10_TIME', value: 0.9, date: '2026-12-02' })], 'manual')} />);
      expect(within(tile('20 yd run-in')).getByText('0.90 s')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(screen.queryByText('Manual entry')).not.toBeInTheDocument();
    });

    it('renders nothing without fly rows', () => {
      const { container } = render(<FlyingRunsCard reportMode flyRows={[]} />);
      expect(container).toBeEmptyDOMElement();
    });
  });
});
