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
  /** A split leg of a device drill (a Flying 20's 10 yd legs) */
  split?: boolean;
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
        ? ({ formula: o.split ? 'direct_import_split' : 'direct_import', runId: o.runId, ...(o.derived ? { derivedFrom: 'DASH_40YD' } : {}) } as FlyRunSourceRow['calculationMetadata'])
        : null,
  };
}

/** A DashR Flying 20 as the importer stores it: FLY20_TIME drill + its 20-30 and 30-40 split legs, one run id */
const fly20 = (runId: string, date: string, drill: number, leg20: number, leg30: number) => [
  m({ metric: 'FLY20_TIME', value: drill, date, runId }),
  m({ metric: 'FLY10_TIME', value: leg20, date, runId, split: true }),
  m({ metric: 'FLY10_TIME_RI30', value: leg30, date, runId, split: true }),
];

/** Dec 2: a Flying 20 and two single 30 yd run-in flies. Nov 18: single flies from 5 and 15. Sep 30, 2025: a Flying 20 */
const DEC2 = [
  ...fly20('a', '2026-12-02', 2.03, 1.03, 1.0),
  m({ metric: 'FLY10_TIME_RI30', value: 0.99, date: '2026-12-02', runId: 'b' }),
  m({ metric: 'FLY10_TIME_RI30', value: 1.01, date: '2026-12-02', runId: 'c' }),
];
const NOV18 = [
  m({ metric: 'FLY10_TIME_RI5', value: 1.14, date: '2026-11-18', runId: 'd' }),
  m({ metric: 'FLY10_TIME_RI15', value: 1.05, date: '2026-11-18', runId: 'e' }),
];
// Older than 12 months before the faked today
const SEP30 = fly20('z', '2025-09-30', 2.1, 1.06, 1.04);
const METERS = [m({ metric: 'FLY10M_TIME', value: 1.2, date: '2026-12-01', runId: 'mm' })];
const ALL = [...DEC2, ...NOV18, ...SEP30];

const KEY = 'athletemetrics:card-collapsed:flying-runs';

const tile = (label: string) => screen.getByRole('group', { name: label });
const historyRows = () => within(screen.getByRole('table', { name: 'Fly drill history' })).getAllByRole('row').slice(1);
const bestCells = () => Array.from(document.querySelectorAll<HTMLElement>('[data-best="true"]:not([data-column="top"])')).map(c => `${c.dataset.column}:${c.textContent}`).sort();

describe('FlyingRunsCard', () => {
  // Per test: vitest.setup.ts restores real timers after every test, so a beforeAll fake clock covered only the first
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 5, 12, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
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

  it('shows a tile per run-in and one for the 20 yd fly: mph first, seconds, trend in mph and the PR date', () => {
    render(<FlyingRunsCard measurements={ALL} />);
    expect(screen.getByRole('heading', { name: 'Flying runs' })).toBeInTheDocument();
    expect(screen.getByText('Max velocity')).toBeInTheDocument();
    expect(screen.getAllByRole('group').map(g => g.getAttribute('aria-label')).filter(l => /run-in|fly/.test(l ?? ''))).toEqual([
      '5 yd run-in',
      '15 yd run-in',
      '20 yd run-in',
      '30 yd run-in',
      '20 yd fly',
    ]);
    const t30 = tile('30 yd run-in');
    expect(within(t30).getByText('20.7 mph')).toBeInTheDocument();
    expect(within(t30).getByText('0.99 s')).toBeInTheDocument();
    // 0.99 s on Dec 2 against 1.04 s (a Flying 20 split) on Sep 30, 2025
    expect(within(t30).getByText('+1.0 mph')).toBeInTheDocument();
    expect(within(t30).getByText('PR Dec 2, 2026')).toBeInTheDocument();
    // The Flying 20 drill: mph over 20 yd, 2.03 s on Dec 2 against 2.10 s
    const t20 = tile('20 yd fly');
    expect(within(t20).getByText('20.2 mph')).toBeInTheDocument();
    expect(within(t20).getByText('2.03 s')).toBeInTheDocument();
    expect(within(t20).getByText('+0.7 mph')).toBeInTheDocument();
    expect(within(t20).getByText('PR Dec 2, 2026')).toBeInTheDocument();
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
    expect(within(rows[0]).getByText('3 reps · best 20.7 mph · lowest 20.3 mph · lowest is 98% of best')).toBeInTheDocument();
    // The Flying 20: its drill time in the Fly cell, its splits under 20-30 and 30-40, Top mph from the splits
    expect(within(rows[1]).getByText('20 yd fly · 2.03 s')).toBeInTheDocument();
    expect(rows[1].querySelector('[data-column="20-30"]')).toHaveTextContent('1.03');
    expect(rows[1].querySelector('[data-column="30-40"]')).toHaveTextContent('1.00');
    expect(rows[1].querySelector('[data-column="top"]')).toHaveTextContent('20.5');
    expect(within(rows[2]).getByText('10 yd fly · from 30')).toBeInTheDocument();
    expect(screen.queryByText(/zone/)).not.toBeInTheDocument();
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
    expect(within(rows[4]).getByText('2 reps · best 19.5 mph · lowest 17.9 mph · lowest is 92% of best')).toBeInTheDocument();
    expect(within(rows[5]).getByText('10 yd fly · from 5')).toBeInTheDocument();
    const other = rows[5].querySelector('[data-column="other"]')!;
    expect(other).toHaveTextContent('5–15 yd · 1.14');
    expect(other).toHaveAttribute('data-fly', 'true');
    expect(rows[6].querySelector('[data-column="other"]')).toHaveTextContent('15–25 yd · 1.05');
  });

  it('shows Flying 20 legs without their drill, and a session with no Top mph by its rep count only', () => {
    render(
      <FlyingRunsCard
        measurements={[
          // The drill row was cut: legs only
          m({ metric: 'FLY10_TIME', value: 1.03, date: '2026-12-02', runId: 'l', split: true }),
          m({ metric: 'FLY10_TIME_RI30', value: 1.0, date: '2026-12-02', runId: 'l', split: true }),
          // Two drills without legs: no Top mph on that date
          m({ metric: 'FLY20_TIME', value: 2.1, date: '2026-11-20', runId: 'p' }),
          m({ metric: 'FLY20_TIME', value: 2.2, date: '2026-11-20', runId: 'q' }),
        ]}
      />,
    );
    const rows = historyRows();
    expect(within(rows[0]).getByText('20 yd fly')).toBeInTheDocument();
    expect(rows[0].querySelector('[data-column="20-30"]')).toHaveTextContent('1.03');
    expect(rows[0].querySelector('[data-column="30-40"]')).toHaveTextContent('1.00');
    expect(within(rows[1]).getByText('2 reps')).toBeInTheDocument();
    expect(within(rows[2]).getByText('20 yd fly · 2.10 s')).toBeInTheDocument();
    expect(rows[2].querySelector('[data-column="top"]')).toHaveTextContent('–');
  });

  it('shows a typed-in or photo 20 yd fly as its own one-rep session with no Top mph', () => {
    render(
      <FlyingRunsCard
        measurements={[
          m({ metric: 'FLY20_TIME', value: 2.05, date: '2026-12-02', source: 'manual' }),
          m({ metric: 'FLY20_TIME', value: 2.08, date: '2026-12-02', source: 'photo' }),
        ]}
      />,
    );
    const rows = historyRows();
    // Two single-row sessions, no session line
    expect(rows).toHaveLength(2);
    expect(screen.queryByText(/^\d+ reps/)).not.toBeInTheDocument();
    expect(within(rows[0]).getByText('20 yd fly · 2.05 s')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Manual entry')).toBeInTheDocument();
    expect(within(rows[1]).getByText('20 yd fly · 2.08 s')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Photo')).toBeInTheDocument();
    for (const row of rows) expect(row.querySelector('[data-column="top"]')).toHaveTextContent('–');
    expect(within(tile('20 yd fly')).getByText('2.05 s')).toBeInTheDocument();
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

  describe('best segment marker', () => {
    it('stars the best leg of each segment column; a Flying 20 split and a single fly share a column', () => {
      // 20–30: a 1.03 beats z 1.06   30–40: b 0.99 beats a 1.00, c 1.01, z 1.04
      render(<FlyingRunsCard measurements={ALL} />);
      expect(bestCells()).toEqual(['20-30:1.03, best', '30-40:0.99, best']);
      expect(document.querySelector('[data-best="true"]')).toHaveAttribute('title', expect.stringContaining('All-time best'));
    });

    it('keeps the best of all runs: a shown rep is not starred when a faster one is outside the range', () => {
      render(<FlyingRunsCard measurements={[...ALL, m({ metric: 'FLY10_TIME_RI30', value: 0.95, date: '2025-09-30', runId: 'y' })]} />);
      expect(bestCells()).toEqual(['20-30:1.03, best']);
    });

    it('stars a typed-in (manual) fly: it is laser-timed and entered by hand', () => {
      render(<FlyingRunsCard measurements={[...ALL, m({ metric: 'FLY10_TIME_RI30', value: 0.8, date: '2026-12-03', source: 'manual' })]} />);
      expect(bestCells()).toEqual(['20-30:1.03, best', '30-40:0.80, best']);
    });

    it('stars the best in a column made only of manual entries', () => {
      const manual = (value: number, date: string) => m({ metric: 'FLY10_TIME', value, date, source: 'manual' });
      render(<FlyingRunsCard measurements={[manual(1.14, '2026-01-14'), manual(1.13, '2025-12-19'), manual(1.15, '2025-12-19')]} />);
      expect(bestCells()).toEqual(['20-30:1.13, best']);
    });

    it('stars the best Top mph, in meters too', () => {
      const { unmount } = render(<FlyingRunsCard measurements={ALL} />);
      expect(document.querySelectorAll('[data-best="true"][data-column="top"]')).toHaveLength(1);
      unmount();
      render(<FlyingRunsCard measurements={[...METERS, m({ metric: 'FLY10M_TIME', value: 1.1, date: '2026-11-01', runId: 'mn' })]} />);
      expect(document.querySelectorAll('[data-best="true"]')).toHaveLength(1);
    });

    it('explains the star in the yards legend', () => {
      render(<FlyingRunsCard measurements={ALL} />);
      expect(screen.getByText(/★ marks the all-time best in each segment and Top mph column/)).toBeInTheDocument();
    });

    it('stars a lone fly', () => {
      render(<FlyingRunsCard measurements={[m({ metric: 'FLY10_TIME_RI30', value: 1.0, date: '2026-12-02', runId: 'p' })]} />);
      expect(bestCells()).toEqual(['30-40:1.00, best']);
    });

    it('keeps the star on the same line as the time', () => {
      render(<FlyingRunsCard measurements={ALL} />);
      expect(document.querySelector('[data-best="true"]')).toHaveClass('whitespace-nowrap');
    });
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

    it('falls back to the best 20 yd fly when no rep has a 10 yd split', () => {
      window.localStorage.setItem(KEY, 'collapsed');
      render(<FlyingRunsCard measurements={[m({ metric: 'FLY20_TIME', value: 2.03, date: '2026-12-02', runId: 'p' })]} />);
      expect(screen.getByText('Best 20 yd fly 20.2 mph · 1 rep (all time)')).toBeInTheDocument();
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
        isSplit: r.calculationMetadata?.formula === 'direct_import_split',
        source: source ?? 'device',
      }));

    it('shows tiles only: no history, no controls, never collapsed', () => {
      window.localStorage.setItem(KEY, 'collapsed');
      const { container } = render(<FlyingRunsCard reportMode flyRows={asReport([...ALL, ...METERS])} />);
      expect(tile('30 yd run-in')).toBeInTheDocument();
      expect(tile('20 yd fly')).toBeInTheDocument();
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

    it('says older runs are left out when the payload was capped, inside each captured block', () => {
      const { container, unmount } = render(<FlyingRunsCard reportMode cappedFrom="2026-03-05" flyRows={asReport([...ALL, ...METERS])} />);
      const blocks = [...container.querySelectorAll<HTMLElement>('[data-report-chart]')];
      for (const b of blocks) expect(within(b).getByText('From Mar 5, 2026: older runs are not included (that day may be incomplete).')).toBeInTheDocument();
      unmount();
      render(<FlyingRunsCard reportMode flyRows={asReport([...ALL])} />);
      expect(screen.queryByText(/older runs are not included/)).not.toBeInTheDocument();
    });

    it('renders nothing without fly rows', () => {
      const { container } = render(<FlyingRunsCard reportMode flyRows={[]} />);
      expect(container).toBeEmptyDOMElement();
    });
  });
});
