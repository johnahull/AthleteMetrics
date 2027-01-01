import { describe, expect, it, vi } from 'vitest';
import type { User } from '@shared/schema';

vi.mock('../db', () => ({ db: {} }));

import { childStatusConflicts, childStatusFrom } from '../services/athlete-identity-merge';

const profile = (fields: Partial<User> = {}) =>
  ({ coppaStatus: 'not_applicable', isMinor: false, birthDate: null, birthYear: null, parentEmail: null, coppaConsentConfirmedAt: null, parentConsentId: null, ...fields }) as User;
const year = new Date().getFullYear();
const confirmedAt = new Date('2026-01-02T00:00:00Z');
const child = profile({
  coppaStatus: 'consented', isMinor: true, birthDate: `${year - 10}-01-01`, birthYear: year - 10, parentEmail: 'parent@example.com',
  coppaConsentConfirmedAt: confirmedAt, parentConsentId: 'consent-1',
});

describe('childStatusFrom', () => {
  it('gives a target without any the whole child status', () => {
    expect(childStatusFrom(child, profile())).toEqual({
      isMinor: true, birthDate: `${year - 10}-01-01`, birthYear: year - 10, parentEmail: 'parent@example.com',
      coppaStatus: 'consented', coppaConsentConfirmedAt: confirmedAt, parentConsentId: 'consent-1',
    });
  });

  it('keeps what the target has', () => {
    const target = profile({ isMinor: true, birthDate: `${year - 11}-01-01`, birthYear: year - 11, parentEmail: 'other@example.com', coppaStatus: 'consent_revoked' });
    expect(childStatusFrom(child, target)).toEqual({});
  });

  it('takes a birth date only when it agrees with the birth year on file', () => {
    expect(childStatusFrom(child, profile({ birthYear: year - 10 })).birthDate).toBe(`${year - 10}-01-01`);
    const other = childStatusFrom(child, profile({ birthYear: year - 11 }));
    expect(other).not.toHaveProperty('birthDate');
    expect(other).not.toHaveProperty('birthYear');
  });

  it.each(['pending_consent', 'needs_parent_email', 'consent_revoked'] as const)('never takes %s, and never overwrites it', (coppaStatus) => {
    expect(childStatusFrom(profile({ coppaStatus }), profile())).not.toHaveProperty('coppaStatus');
    expect(childStatusFrom(child, profile({ coppaStatus }))).not.toHaveProperty('coppaStatus');
  });
});

describe('childStatusConflicts', () => {
  it.each(['pending_consent', 'needs_parent_email', 'consent_revoked'] as const)('blocks a source with %s unless the target has the same', (coppaStatus) => {
    expect(childStatusConflicts(profile({ coppaStatus }), profile())).toHaveLength(1);
    expect(childStatusConflicts(profile({ coppaStatus }), profile({ coppaStatus }))).toEqual([]);
    expect(childStatusConflicts(profile(), profile({ coppaStatus }))).toEqual([]);
  });

  it('blocks an adult and a minor, also when only the birth year is known, and nothing when the age is unknown', () => {
    const adult = profile({ birthDate: '1990-01-01' });
    expect(childStatusConflicts(child, adult)).toHaveLength(1);
    expect(childStatusConflicts(adult, profile({ birthYear: year - 10 }))).toHaveLength(1);
    expect(childStatusConflicts(profile({ birthYear: 1990 }), child)).toHaveLength(1);
    expect(childStatusConflicts(profile({ birthYear: year - 18 }), profile({ birthDate: `${year - 15}-01-01` }))).toEqual([]); // 17 or 18
    expect(childStatusConflicts(child, profile())).toEqual([]);
  });

  it.each([{ isMinor: true }, { coppaStatus: 'consented' }, { parentEmail: 'parent@example.com' }] as Partial<User>[])('blocks an adult and an undated profile with %o', (evidence) => {
    const adult = profile({ birthDate: '1990-01-01', birthYear: 1990 });
    expect(childStatusConflicts(adult, profile(evidence))).toHaveLength(1);
    expect(childStatusConflicts(profile(evidence), adult)).toHaveLength(1);
    expect(childStatusConflicts(child, profile(evidence))).toEqual([]);
    expect(childStatusConflicts(profile({ birthDate: '1990-01-01' }), profile({ birthYear: 1990, ...evidence }))).toEqual([]); // the year decides
  });

  it('blocks a merge that would make the target a child under 13 without a consent process', () => {
    const noConsent = profile({ birthDate: `${year - 10}-01-01`, birthYear: year - 10 });
    expect(childStatusConflicts(noConsent, profile())).toHaveLength(1);
    expect(childStatusConflicts(profile({ birthYear: year - 10 }), profile())).toHaveLength(1);
    expect(childStatusConflicts(noConsent, profile({ birthYear: year - 13 }))).toHaveLength(0); // 12 or 13: takes no date of another year
    expect(childStatusConflicts(noConsent, noConsent)).toEqual([]); // was already
    expect(childStatusConflicts(profile(), noConsent)).toEqual([]); // the other direction
    expect(childStatusConflicts(noConsent, profile({ coppaStatus: 'consented' }))).toEqual([]);
    expect(childStatusConflicts(profile({ birthDate: `${year - 15}-01-01` }), profile())).toEqual([]);
  });

  it('blocks a child under 13 and a teenager, also when only the birth year is known', () => {
    const teen = profile({ birthDate: `${year - 15}-01-01` });
    expect(childStatusConflicts(child, teen)).toHaveLength(1);
    expect(childStatusConflicts(teen, child)).toHaveLength(1);
    expect(childStatusConflicts(child, profile({ birthYear: year - 15 }))).toHaveLength(1);
    expect(childStatusConflicts(child, profile({ birthYear: year - 13 }))).toEqual([]); // 12 or 13
    expect(childStatusConflicts(teen, profile({ birthYear: year - 16 }))).toEqual([]);
  });
});
