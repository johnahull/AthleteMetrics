import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { SprintRunsCard } from '../SprintRunsCard';
import type { SprintRunMeasurement } from '@/utils/sprint-runs';

let n = 0;
function m(metric: string, value: number, date: string, runId: string, parentMetric?: string): SprintRunMeasurement {
  n += 1;
  return {
    metric,
    value: String(value),
    date,
    isVerified: true,
    organizationId: 'org-1',
    importBatchId: null,
    notes: null,
    calculationMetadata: {
      formula: parentMetric ? 'direct_import_split' : 'direct_import',
      runId,
      ...(parentMetric ? { parentMetric } : {}),
    },
  };
}

/** A 20 yd (or m) drill with a 10 split: two gates and one interval */
function run(runId: string, date: string, t10: number, t20: number, unit: 'YD' | 'M' = 'YD') {
  return [m(`DASH_20${unit}`, t20, date, runId), m(`DASH_10${unit}`, t10, date, runId, `DASH_20${unit}`)];
}

const day = (i: number) => `2026-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`;

describe('SprintRunsCard reportMode', () => {
  // The dashboard's default 12 month window is relative to today; report mode must ignore it
  // Per test: vitest.setup.ts restores real timers after every test, so a beforeAll fake clock covered only the first
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 21, 12, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows every run it is given, with no range, unit or expand controls', () => {
    render(<SprintRunsCard reportMode measurements={[...run('a', '2024-01-05', 1.9, 3.3), ...run('b', '2026-10-01', 1.8, 3.2)]} />);
    expect(screen.getByText('Jan 5, 2024')).toBeInTheDocument();
    expect(screen.getByText('Oct 1, 2026')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Time range' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Distance unit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('never stars a best segment, in the tables or the hint', () => {
    const { container } = render(
      <SprintRunsCard reportMode detail="full" measurements={[...run('a', '2026-09-01', 1.9, 3.3), ...run('b', '2026-10-01', 1.8, 3.2)]} />,
    );
    expect(container.querySelector('[data-best]')).toBeNull();
    expect(container).not.toHaveTextContent('★');
  });

  it('renders yards and meters one after the other when the athlete has both', () => {
    const { container } = render(
      <SprintRunsCard reportMode measurements={[...run('a', '2026-09-01', 1.9, 3.3), ...run('b', '2026-09-02', 2.0, 3.5, 'M')]} />,
    );
    expect(screen.getByRole('columnheader', { name: '20 yd' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '20 m' })).toBeInTheDocument();
    const titles = [...container.querySelectorAll('[data-report-chart-title]')].map(e => e.getAttribute('data-report-chart-title'));
    expect(titles.some(t => t?.includes('Yards'))).toBe(true);
    expect(titles.some(t => t?.includes('Meters'))).toBe(true);
  });

  it('marks a summary block and table blocks for the PDF capture, none nested in another', () => {
    const { container } = render(<SprintRunsCard reportMode measurements={[...run('a', '2026-09-01', 1.9, 3.3)]} />);
    const blocks = [...container.querySelectorAll<HTMLElement>('[data-report-chart]')];
    expect(blocks.map(b => b.getAttribute('data-report-chart'))).toEqual(['sprintRuns:YD:summary', 'sprintRuns:YD:table:1']);
    for (const a of blocks) for (const b of blocks) if (a !== b) expect(a.contains(b)).toBe(false);
  });

  it('splits a long table into blocks of at most 12 runs, each with its own header', () => {
    const many = Array.from({ length: 30 }, (_, i) => run(`r${i}`, day(i), 1.9, 3.3)).flat();
    const { container } = render(<SprintRunsCard reportMode measurements={many} />);
    const tables = [...container.querySelectorAll<HTMLElement>('[data-report-chart^="sprintRuns:YD:table"]')];
    expect(tables).toHaveLength(3);
    expect(tables.map(t => within(t).getAllByRole('row').length - 1)).toEqual([12, 12, 6]);
    for (const t of tables) expect(within(t).getByRole('columnheader', { name: 'Date' })).toBeInTheDocument();
  });

  it('shows the newest 48 runs of a unit and says how many were left out', () => {
    const many = Array.from({ length: 60 }, (_, i) => run(`r${i}`, day(i), 1.9, 3.3)).flat();
    const { container } = render(<SprintRunsCard reportMode measurements={many} />);
    expect(container.querySelectorAll('[data-report-chart^="sprintRuns:YD:table"]')).toHaveLength(4);
    expect(screen.getByText(/Showing the newest 48 of 60 runs/)).toBeInTheDocument();
  });

  it('names each table block, since the blocks share one heading', () => {
    const many = Array.from({ length: 30 }, (_, i) => run(`r${i}`, day(i), 1.9, 3.3)).flat();
    render(<SprintRunsCard reportMode measurements={many} />);
    expect(screen.getByRole('table', { name: 'Sprint runs — Yards (2 of 3)' })).toBeInTheDocument();
  });

  it('still badges the fastest run in the given window as PR', () => {
    render(<SprintRunsCard reportMode measurements={[...run('a', '2026-09-01', 1.9, 3.4), ...run('b', '2026-09-08', 1.8, 3.2)]} />);
    expect(screen.getAllByText('PR')).toHaveLength(1);
  });

  it('shows the Top 10 yd mph column', () => {
    render(<SprintRunsCard reportMode measurements={[...run('a', '2026-09-01', 1.9, 3.3)]} />);
    expect(screen.getByRole('columnheader', { name: 'Top 10 yd mph' })).toBeInTheDocument();
    // 10–20 in 1.4 s
    expect(screen.getByRole('table').querySelector('[data-column="top-mph"]')?.textContent).toBe('14.6');
  });

  it('shows the best fly 10 cards only with showBestFlies (snapshots from before fly rows)', () => {
    const rows = [...run('a', '2026-09-01', 1.9, 3.3)];
    const { unmount } = render(<SprintRunsCard reportMode measurements={rows} />);
    expect(screen.queryByRole('group', { name: 'Best fly 10 (RI10)' })).not.toBeInTheDocument();
    unmount();
    render(<SprintRunsCard reportMode showBestFlies measurements={rows} />);
    expect(screen.getByRole('group', { name: 'Best fly 10 (RI10)' })).toBeInTheDocument();
  });

  it('ignores a stored collapsed state: the PDF capture needs the content', () => {
    window.localStorage.setItem('athletemetrics:card-collapsed:sprint-runs', 'collapsed');
    try {
      render(<SprintRunsCard reportMode measurements={[...run('a', '2026-09-01', 1.9, 3.3)]} />);
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Sprint runs' }).parentElement?.tagName).not.toBe('BUTTON');
    } finally {
      window.localStorage.clear();
    }
  });

  describe('summary level', () => {
    const year = [
      ...run('a1', '2026-01-05', 1.9, 3.4),
      ...run('a2', '2026-01-05', 1.9, 3.3), // first session's best
      ...run('b', '2026-03-01', 1.85, 3.25),
      ...run('c', '2026-05-01', 1.8, 3.1), // best of the last two sessions
      ...run('d', '2026-06-01', 1.75, 3.15),
    ];

    it('shows the tiles, a best Top 10 mph tile and the change over the window, with no run table', () => {
      const { container } = render(<SprintRunsCard reportMode detail="summary" measurements={year} />);
      expect(screen.getByRole('group', { name: 'Best 20 yd' })).toHaveTextContent('3.10 s');
      expect(screen.getByRole('group', { name: 'Runs recorded' })).toHaveTextContent('5');
      // Run c: 10–20 in 1.3 s, the fastest segment
      const top = screen.getByRole('group', { name: 'Best Top 10 yd mph' });
      expect(top).toHaveTextContent('15.7 mph');
      expect(top).toHaveTextContent('May 1, 2026');
      expect(screen.getByText(/^Change at 20 yd:/)).toHaveTextContent(
        'Change at 20 yd: 0.20 s faster (6.1%). Best of the first session 3.30 s (Jan 5, 2026); best of the last 2 sessions 3.10 s (May 1, 2026 – Jun 1, 2026).',
      );
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(screen.queryByText(/Cumulative gate times/)).not.toBeInTheDocument();
      expect([...container.querySelectorAll('[data-report-chart]')].map(e => e.getAttribute('data-report-chart'))).toEqual(['sprintRuns:YD:summary']);
    });

    it('calls a change under 2% within normal variation', () => {
      render(<SprintRunsCard reportMode detail="summary" measurements={[...run('a', '2026-01-05', 1.9, 3.3), ...run('b', '2026-02-05', 1.9, 3.28)]} />);
      expect(screen.getByText(/^Change at 20 yd:/)).toHaveTextContent(
        'Change at 20 yd: within normal variation (0.61%). Best of the first session 3.30 s (Jan 5, 2026); best of the last session 3.28 s (Feb 5, 2026).',
      );
    });

    it('shows two decimals under the 2% rule, so just under 2% does not read as 2.0%', () => {
      render(<SprintRunsCard reportMode detail="summary" measurements={[...run('a', '2026-01-05', 1.9, 5.0), ...run('b', '2026-02-05', 1.9, 4.901)]} />);
      expect(screen.getByText(/^Change at 20 yd:/)).toHaveTextContent('Change at 20 yd: within normal variation (1.98%).');
    });

    it('says slower with the size and no sign', () => {
      render(<SprintRunsCard reportMode detail="summary" measurements={[...run('a', '2026-01-05', 1.9, 3.3), ...run('b', '2026-02-05', 1.9, 3.5)]} />);
      expect(screen.getByText(/^Change at 20 yd:/)).toHaveTextContent('Change at 20 yd: 0.20 s slower (6.1%). Best of the first session 3.30 s');
    });

    it('calls exactly 2% a real change', () => {
      render(<SprintRunsCard reportMode detail="summary" measurements={[...run('a', '2026-01-05', 1.9, 5.0), ...run('b', '2026-02-05', 1.9, 4.9)]} />);
      expect(screen.getByText(/^Change at 20 yd:/)).toHaveTextContent('Change at 20 yd: 0.10 s faster (2.0%).');
    });

    it('never prints a signed zero for no change', () => {
      render(<SprintRunsCard reportMode detail="summary" measurements={[...run('a', '2026-01-05', 1.9, 3.3), ...run('b', '2026-02-05', 1.9, 3.3)]} />);
      expect(screen.getByText(/^Change at 20 yd:/)).toHaveTextContent('Change at 20 yd: within normal variation (0.00%).');
    });

    it('drops the best tile\'s since-first-run note when the change line is shown, keeps it otherwise', () => {
      const { unmount } = render(<SprintRunsCard reportMode detail="summary" measurements={year} />);
      expect(screen.getByRole('group', { name: 'Best 20 yd' })).not.toHaveTextContent(/since/);
      unmount();
      const { unmount: u2 } = render(<SprintRunsCard reportMode detail="summary" cappedFrom="2026-01-05" measurements={year} />);
      expect(screen.getByRole('group', { name: 'Best 20 yd' })).toHaveTextContent('−0.20 s since Jan 5, 2026');
      u2();
      render(<SprintRunsCard reportMode detail="full" measurements={year} />);
      expect(screen.getByRole('group', { name: 'Best 20 yd' })).toHaveTextContent('−0.20 s since Jan 5, 2026');
    });

    it('with both units, renders each named and keeps the capped note inside each captured summary block', () => {
      const both = [...run('a', '2026-01-05', 1.9, 3.3), ...run('b', '2026-01-06', 2.0, 3.5, 'M')];
      const { container } = render(<SprintRunsCard reportMode detail="summary" cappedFrom="2026-01-05" measurements={both} />);
      expect(screen.getByRole('heading', { name: 'Yards' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Meters' })).toBeInTheDocument();
      for (const unit of ['YD', 'M']) {
        const block = container.querySelector<HTMLElement>(`[data-report-chart="sprintRuns:${unit}:summary"]`)!;
        expect(within(block).getByText('From Jan 5, 2026: older runs are not included (that day may be incomplete).')).toBeInTheDocument();
      }
      expect(container.querySelectorAll('[data-report-chart]')).toHaveLength(2);
    });

    it('has no change line with one session', () => {
      render(<SprintRunsCard reportMode detail="summary" measurements={[...run('a', '2026-01-05', 1.9, 3.3), ...run('b', '2026-01-05', 1.8, 3.2)]} />);
      expect(screen.queryByText(/^Change at/)).not.toBeInTheDocument();
    });

    it('labels the Top mph tile by unit', () => {
      render(<SprintRunsCard reportMode detail="summary" measurements={[...run('a', '2026-01-05', 1.9, 3.3, 'M')]} />);
      expect(screen.getByRole('group', { name: 'Best Top 10 m mph' })).toBeInTheDocument();
    });

    it('when capped says where the runs start and drops the change line', () => {
      render(<SprintRunsCard reportMode detail="summary" cappedFrom="2026-01-05" measurements={year} />);
      expect(screen.getByText('From Jan 5, 2026: older runs are not included (that day may be incomplete).')).toBeInTheDocument();
      expect(screen.queryByText(/^Change at/)).not.toBeInTheDocument();
    });
  });

  describe('every run level', () => {
    it('is the default: tables, no Top mph tile or change line', () => {
      render(<SprintRunsCard reportMode measurements={[...run('a', '2026-01-05', 1.9, 3.3), ...run('b', '2026-02-05', 1.8, 3.1)]} />);
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Best Top 10 yd mph' })).not.toBeInTheDocument();
      expect(screen.queryByText(/^Change at/)).not.toBeInTheDocument();
    });

    it('when capped says where the runs start, in the captured summary block', () => {
      const { container } = render(<SprintRunsCard reportMode detail="full" cappedFrom="2026-01-05" measurements={[...run('a', '2026-01-05', 1.9, 3.3)]} />);
      const summary = container.querySelector<HTMLElement>('[data-report-chart="sprintRuns:YD:summary"]')!;
      expect(within(summary).getByText('From Jan 5, 2026: older runs are not included (that day may be incomplete).')).toBeInTheDocument();
      expect(screen.getByRole('table')).toBeInTheDocument();
    });
  });

  it('does not add capture markers on the dashboard', () => {
    const { container } = render(<SprintRunsCard measurements={[...run('a', '2026-09-01', 1.9, 3.3)]} />);
    expect(container.querySelector('[data-report-chart]')).toBeNull();
  });
});
