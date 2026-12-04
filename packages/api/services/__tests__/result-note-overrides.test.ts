import { describe, it, expect } from 'vitest';
import { applyResultNoteOverrides, type MetricResultNote } from '../result-note';
import type { StoredResultNotes } from '@shared/result-notes';

const auto: Record<string, MetricResultNote> = {
  FLY10_TIME: { band: 'near', note: 'auto fly' },
  VERTICAL_JUMP: { band: 'ahead', note: 'auto vj' },
};
const stored = (over: Partial<StoredResultNotes[string]> & { status: 'ahead' | 'near' | 'behind' }): StoredResultNotes[string] =>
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
