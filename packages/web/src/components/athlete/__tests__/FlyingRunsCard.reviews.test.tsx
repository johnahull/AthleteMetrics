import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FlyingRunsCard } from '../FlyingRunsCard';
import type { FlyRunMeasurement } from '@/utils/fly-runs';
import type { PlaceableReview } from '@/utils/run-reviews';

const fly = (runId: string | null, date: string, source: FlyRunMeasurement['source'] = 'device'): FlyRunMeasurement => ({
  metric: 'FLY10_TIME_RI30', value: '1.00', date, isVerified: true, organizationId: 'org-1',
  importBatchId: source === 'device' ? 'b' : null, runId, isSplit: false, source,
});
const review = (id: string, sessionDate: string | null, runId: string | null = null): PlaceableReview =>
  ({ id, title: `Title ${id}`, videoUrl: `https://www.youtube.com/watch?v=${id.padEnd(11, 'x')}`, sessionDate, runId, organizationId: 'org-1' });

// Fake only Date: the 12-month range filter is relative to today
const rows = [fly('a', '2026-12-02'), fly('b', '2026-12-02'), fly('c', '2026-11-18')];

describe('FlyingRunsCard run reviews', () => {
  it('shows a link on the rep the review is linked to', () => {
    render(<FlyingRunsCard flyRows={rows} runReviews={{ reviews: [review('r1', '2026-12-02', 'b')] }} />);
    const link = screen.getByRole('link', { name: /form review video: Title r1/i });
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('puts a session-only review on one rep of that date', () => {
    render(<FlyingRunsCard flyRows={rows} runReviews={{ reviews: [review('r2', '2026-12-02')] }} />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('no links or add buttons without runReviews; none without onAdd', () => {
    const { rerender } = render(<FlyingRunsCard flyRows={rows} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(<FlyingRunsCard flyRows={rows} runReviews={{ reviews: [] }} />);
    expect(screen.queryByRole('button', { name: /add form review/i })).not.toBeInTheDocument();
  });

  it('with onAdd, a device rep with a run id passes its date and run id; a rep without one passes the date only', async () => {
    const onAdd = vi.fn();
    render(<FlyingRunsCard flyRows={[...rows, fly(null, '2026-11-18')]} runReviews={{ reviews: [], onAdd }} />);
    const buttons = screen.getAllByRole('button', { name: /add form review/i });
    expect(buttons).toHaveLength(4);
    const nov = screen.getAllByRole('row').find(r => within(r).queryByText('Nov 18, 2026') && within(r).queryByRole('button', { name: /add form review/i }));
    await userEvent.click(within(nov!).getAllByRole('button', { name: /add form review/i })[0]);
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ sessionDate: '2026-11-18', organizationId: 'org-1' }));
  });
});
