import { describe, it, expect } from 'vitest';
import { placeReviews, type PlaceableReview } from '../run-reviews';

const run = (key: string, date: string, runId?: string) => ({ key, date, ...(runId ? { runId } : {}) });
const review = (id: string, sessionDate: string | null, runId: string | null = null): PlaceableReview =>
  ({ id, title: `t-${id}`, videoUrl: `https://www.youtube.com/watch?v=${id.padEnd(11, 'a')}`, sessionDate, runId });

// newest first, like groupSprintRuns
const runs = [run('run|b', '2026-10-30', 'b'), run('run|a', '2026-10-30', 'a'), run('pool|o|2026-10-01', '2026-10-01')];

describe('placeReviews', () => {
  it('puts a review on the run it is linked to', () => {
    const placed = placeReviews(runs, [review('r1', '2026-10-30', 'a')]);
    expect(placed.get('run|a')?.map(r => r.id)).toEqual(['r1']);
    expect(placed.has('run|b')).toBe(false);
  });

  it('puts a session-only review on the first (newest) run of that date', () => {
    const placed = placeReviews(runs, [review('r1', '2026-10-30')]);
    expect(placed.get('run|b')?.map(r => r.id)).toEqual(['r1']);
    expect(placed.has('run|a')).toBe(false);
  });

  it('falls back to the session when the linked run is not shown (re-import, other range)', () => {
    const placed = placeReviews(runs, [review('r1', '2026-10-30', 'gone')]);
    expect(placed.get('run|b')?.map(r => r.id)).toEqual(['r1']);
  });

  it('shows a manual-row (pooled) day by date', () => {
    expect(placeReviews(runs, [review('r1', '2026-10-01')]).get('pool|o|2026-10-01')).toHaveLength(1);
  });

  it('drops reviews with no session date or a date with no shown run, and keeps input order', () => {
    const placed = placeReviews(runs, [review('r1', null), review('r2', '2026-01-01'), review('r3', '2026-10-30'), review('r4', '2026-10-30')]);
    expect([...placed.keys()]).toEqual(['run|b']);
    expect(placed.get('run|b')?.map(r => r.id)).toEqual(['r3', 'r4']);
  });

  it('empty inputs give an empty map', () => {
    expect(placeReviews([], [review('r1', '2026-10-30')]).size).toBe(0);
    expect(placeReviews(runs, []).size).toBe(0);
  });
});
