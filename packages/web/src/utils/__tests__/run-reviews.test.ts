import { describe, it, expect } from 'vitest';
import { placeReviews, reviewTarget, type PlaceableReview } from '../run-reviews';

const run = (key: string, date: string, runId?: string, organizationId?: string) =>
  ({ key, date, ...(runId ? { runId } : {}), ...(organizationId ? { organizationId } : {}) });
const review = (id: string, sessionDate: string | null, runId: string | null = null, organizationId?: string): PlaceableReview =>
  ({ id, title: `t-${id}`, videoUrl: `https://www.youtube.com/watch?v=${id.padEnd(11, 'a')}`, sessionDate, runId, ...(organizationId ? { organizationId } : {}) });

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

describe('placeReviews: runs shown elsewhere and organizations (PR 2 review)', () => {
  it('a review whose run exists on another card, unit or range is not repeated here', () => {
    const known = new Set(['a', 'b', 'elsewhere']);
    expect(placeReviews(runs, [review('r1', '2026-10-30', 'elsewhere')], known).size).toBe(0);
  });

  it('a run id nobody has (re-import) still falls back to the session, even with a known set', () => {
    const known = new Set(['a', 'b']);
    expect(placeReviews(runs, [review('r1', '2026-10-30', 'gone')], known).get('run|b')).toHaveLength(1);
  });

  it('a session-only review is still placed with a known set', () => {
    expect(placeReviews(runs, [review('r1', '2026-10-30')], new Set(['elsewhere'])).get('run|b')).toHaveLength(1);
  });

  it('a session is one organization and one date: a review of another organization is not placed on this run', () => {
    const orgRuns = [run('run|x', '2026-10-30', 'x', 'org-A'), run('run|y', '2026-10-30', 'y', 'org-B')];
    const placed = placeReviews(orgRuns, [review('r1', '2026-10-30', null, 'org-B'), review('r2', '2026-10-30', null, 'org-C')]);
    expect(placed.get('run|y')?.map(r => r.id)).toEqual(['r1']);
    expect(placed.has('run|x')).toBe(false);
    expect([...placed.values()].flat().map(r => r.id)).not.toContain('r2');
  });
});

describe('reviewTarget', () => {
  it('carries the date, and the run and organization only when known', () => {
    expect(reviewTarget('2026-10-30')).toEqual({ sessionDate: '2026-10-30' });
    expect(reviewTarget('2026-10-30', 'r1', 'org-1')).toEqual({ sessionDate: '2026-10-30', runId: 'r1', organizationId: 'org-1' });
    expect(reviewTarget('2026-10-30', undefined, null)).toEqual({ sessionDate: '2026-10-30' });
  });
});
