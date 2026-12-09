import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SprintRunsCard } from '../SprintRunsCard';
import type { SprintRunMeasurement } from '@/utils/sprint-runs';
import type { PlaceableReview } from '@/utils/run-reviews';

const row = (metric: string, value: number, date: string, runId: string, split?: boolean, parent?: string): SprintRunMeasurement => ({
  metric, value: String(value), date, isVerified: true, organizationId: 'org-1', importBatchId: null, notes: null,
  calculationMetadata: { formula: split ? 'direct_import_split' : 'direct_import', runId, ...(parent ? { parentMetric: parent } : {}) },
});
const run = (runId: string, date: string, total: number) => [
  row('DASH_40YD', total, date, runId),
  row('DASH_10YD', 1.9, date, runId, true, 'DASH_40YD'),
];
// two runs on Oct 17 (b newest-first within the day by key), one on Aug 29
const measurements = [...run('a', '2026-10-17', 5.6), ...run('b', '2026-10-17', 5.5), ...run('old', '2026-08-29', 5.9)];

const review = (id: string, sessionDate: string | null, runId: string | null = null): PlaceableReview =>
  ({ id, title: `Title ${id}`, videoUrl: `https://www.youtube.com/watch?v=${id.padEnd(11, 'x')}`, sessionDate, runId, organizationId: 'org-1' });

const rowFor = (dateText: string, index = 0) =>
  screen.getAllByRole('row').slice(1).filter(r => within(r).queryByText(dateText))[index];

describe('SprintRunsCard run reviews', () => {
  it('shows a video link on the run the review is linked to, opening in a new tab', () => {
    render(<SprintRunsCard measurements={measurements} runReviews={{ reviews: [review('r1', '2026-10-17', 'a')] }} />);
    const link = screen.getByRole('link', { name: /form review video: Title r1/i });
    expect(link).toHaveAttribute('href', 'https://www.youtube.com/watch?v=r1xxxxxxxxx');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('puts a session-only review on the first run of that date only', () => {
    render(<SprintRunsCard measurements={measurements} runReviews={{ reviews: [review('r2', '2026-10-17')] }} />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(within(rowFor('Oct 17, 2026', 0)).getByRole('link')).toBeInTheDocument();
    expect(within(rowFor('Oct 17, 2026', 1)).queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows no links and no add buttons without runReviews', () => {
    render(<SprintRunsCard measurements={measurements} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add form review/i })).not.toBeInTheDocument();
  });

  it('shows no add button without onAdd (athlete view)', () => {
    render(<SprintRunsCard measurements={measurements} runReviews={{ reviews: [] }} />);
    expect(screen.queryByRole('button', { name: /add form review/i })).not.toBeInTheDocument();
  });

  it('with onAdd, each device run has an add button that passes its date and run id', async () => {
    const onAdd = vi.fn();
    render(<SprintRunsCard measurements={measurements} runReviews={{ reviews: [], onAdd }} />);
    const buttons = screen.getAllByRole('button', { name: /add form review for the run on/i });
    expect(buttons).toHaveLength(3);
    await userEvent.click(within(rowFor('Aug 29, 2026')).getByRole('button', { name: /add form review/i }));
    expect(onAdd).toHaveBeenCalledWith({ sessionDate: '2026-08-29', runId: 'old', organizationId: 'org-1' });
  });

  it('the add button never shows in report mode', () => {
    render(<SprintRunsCard measurements={measurements} reportMode runReviews={{ reviews: [], onAdd: vi.fn() }} />);
    expect(screen.queryByRole('button', { name: /add form review/i })).not.toBeInTheDocument();
  });

  it('a review of a run that exists but is not shown here (known elsewhere) gets no link on another run', () => {
    render(<SprintRunsCard measurements={measurements} runReviews={{ reviews: [review('r3', '2026-10-17', 'elsewhere')], knownRunIds: new Set(['elsewhere', 'a', 'b', 'old']) }} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('a review with a kinogram gets an image button that opens the image; an image-only review gets no video link', async () => {
    const imageOnly = { ...review('r4', '2026-10-17', 'a'), videoUrl: null, hasImage: true };
    render(<SprintRunsCard measurements={measurements} runReviews={{ reviews: [imageOnly] }} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await userEvent.click(within(rowFor('Oct 17, 2026', 0)).getByRole('button', { name: 'Kinogram: Title r4' }));
    expect(await screen.findByAltText('Kinogram: Title r4')).toHaveAttribute('src', '/api/athlete-form-reviews/r4/image');
  });
});
