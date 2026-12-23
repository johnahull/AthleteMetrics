import { describe, it, expect } from 'vitest';
import { applyResultNoteOverrides, resolveResultNotes, withLiveResultNotes, type MetricResultNote } from '../result-note';
import type { StoredResultNotes } from '@shared/result-notes';

const auto: Record<string, MetricResultNote> = {
  FLY10_TIME: { band: 'near', note: 'auto fly' },
  VERTICAL_JUMP: { band: 'ahead', note: 'auto vj' },
};
const stored = (over: Partial<StoredResultNotes[string]> & { status: 'ahead' | 'near' | 'behind' | null }): StoredResultNotes[string] =>
  ({ text: 'coach words', editedBy: 'u', editedAt: '2026-01-01T00:00:00.000Z', ...over });

describe('applyResultNoteOverrides', () => {
  it('returns the automatic notes when nothing is stored', () => {
    expect(applyResultNoteOverrides(auto, null)).toEqual(auto);
    expect(applyResultNoteOverrides(undefined, { FLY10_TIME: stored({ status: 'near' }) })).toBeUndefined();
  });
  it('uses the coach text when the stored status equals the current band', () => {
    const out = applyResultNoteOverrides(auto, { FLY10_TIME: stored({ status: 'near' }) })!;
    expect(out.FLY10_TIME).toMatchObject({ band: 'near', note: 'coach words', autoNote: 'auto fly' });
    expect(out.FLY10_TIME.stale).toBeUndefined();
    expect(out.VERTICAL_JUMP).toEqual(auto.VERTICAL_JUMP);
  });
  it('falls back to the automatic note and flags stale when the band moved', () => {
    const out = applyResultNoteOverrides(auto, { FLY10_TIME: stored({ status: 'behind' }) })!;
    expect(out.FLY10_TIME).toMatchObject({ band: 'near', note: 'auto fly', stale: true });
  });
  it('marks a hidden metric whatever the band', () => {
    const out = applyResultNoteOverrides(auto, { FLY10_TIME: stored({ status: 'behind', text: '', hidden: true }) })!;
    expect(out.FLY10_TIME).toMatchObject({ hidden: true, autoNote: 'auto fly' });
  });
  it('re-resolves from autoNote when an entry already carries an override (live merge over a snapshot)', () => {
    const frozen = { FLY10_TIME: { band: 'near' as const, note: 'old coach', autoNote: 'auto fly' } };
    expect(applyResultNoteOverrides(frozen, {})!.FLY10_TIME).toEqual({ band: 'near', note: 'auto fly' });
    expect(applyResultNoteOverrides(frozen, { FLY10_TIME: stored({ status: 'near', text: 'new' }) })!.FLY10_TIME.note).toBe('new');
  });
  it('ignores stored entries for metrics with no automatic result', () => {
    expect(applyResultNoteOverrides(auto, { OTHER: stored({ status: 'near' }) })).toEqual(auto);
  });
});

describe('resolveResultNotes', () => {
  const codes = ['FLY10_TIME', 'VERTICAL_JUMP', 'WEIGHT_LBS'];
  const resolve = (entry: StoredResultNotes) => resolveResultNotes(auto, entry, codes);

  it('has no unrated entry for a metric without a stored note, and none for a code without a result', () => {
    expect(resolve({}).unratedNotes).toEqual({});
    expect(resolve({ GONE: stored({ status: null }) }).unratedNotes).toEqual({});
    expect(resolveResultNotes(auto, null, codes)).toEqual({ resultNotes: auto, unratedNotes: {} });
  });
  it('shows a note written without a status, outside resultNotes (which never holds an entry without a band)', () => {
    const out = resolve({ WEIGHT_LBS: stored({ status: null }) });
    expect(out.unratedNotes).toEqual({ WEIGHT_LBS: { note: 'coach words' } });
    expect(out.resultNotes).toEqual(auto);
  });
  it('is stale without text when the status it was written at is gone', () => {
    expect(resolve({ WEIGHT_LBS: stored({ status: 'near' }) }).unratedNotes).toEqual({ WEIGHT_LBS: { note: null, stale: true } });
  });
  it('hidden gives the marker and never the text', () => {
    expect(resolve({ WEIGHT_LBS: stored({ status: null, hidden: true }) }).unratedNotes).toEqual({ WEIGHT_LBS: { note: null, hidden: true } });
  });
  it('a note written without a status goes stale when a status appears', () => {
    const out = resolve({ FLY10_TIME: stored({ status: null }) });
    expect(out.resultNotes!.FLY10_TIME).toEqual({ band: 'near', note: 'auto fly', stale: true });
    expect(out.unratedNotes).toEqual({});
  });
});

describe('withLiveResultNotes', () => {
  const snapshot = { athlete: { measurements: { FLY10_TIME: 1.2, WEIGHT_LBS: 150 }, resultNotes: { FLY10_TIME: auto.FLY10_TIME } } };

  it('adds unrated notes to a snapshot frozen before they existed', () => {
    const live = withLiveResultNotes(snapshot, { WEIGHT_LBS: stored({ status: null }) }) as any;
    expect(live.athlete.unratedNotes).toEqual({ WEIGHT_LBS: { note: 'coach words' } });
    expect(live.athlete.resultNotes).toEqual(snapshot.athlete.resultNotes);
  });
  it('leaves a snapshot without resultNotes untouched', () => {
    const old = { athlete: { measurements: { WEIGHT_LBS: 150 } } };
    expect(withLiveResultNotes(old, { WEIGHT_LBS: stored({ status: null }) })).toBe(old);
  });
  it('carries no stale flag', () => {
    const live = withLiveResultNotes(snapshot, { FLY10_TIME: stored({ status: 'behind' }), WEIGHT_LBS: stored({ status: 'near' }) });
    expect(JSON.stringify(live)).not.toContain('stale');
    expect((live as any).athlete.resultNotes.FLY10_TIME).toEqual({ band: 'near', note: 'auto fly' });
  });
});
