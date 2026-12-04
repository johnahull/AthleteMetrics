import { describe, it, expect } from 'vitest';
// @ts-expect-error plain ESM script helper, no type declarations
import { parseDeploymentList, findNewDeployment, versionMatches } from '../../scripts/lib/deploy-checks.js';

describe('parseDeploymentList', () => {
  it('accepts the bare array that Railway CLI 5.x prints', () => {
    expect(parseDeploymentList([{ id: 'a' }])).toEqual([{ id: 'a' }]);
  });

  it('accepts the older { data: [...] } shape', () => {
    expect(parseDeploymentList({ data: [{ id: 'a' }] })).toEqual([{ id: 'a' }]);
  });

  it('returns an empty list for anything else', () => {
    expect(parseDeploymentList(null)).toEqual([]);
    expect(parseDeploymentList({})).toEqual([]);
    expect(parseDeploymentList('x')).toEqual([]);
  });
});

describe('findNewDeployment', () => {
  const list = [{ id: 'new' }, { id: 'old' }];

  it('returns the newest deployment that is not the one running before the deploy', () => {
    expect(findNewDeployment(list, 'old')).toEqual({ id: 'new' });
  });

  it('returns null while the newest deployment is still the previous one', () => {
    expect(findNewDeployment([{ id: 'old' }], 'old')).toBeNull();
  });

  it('treats the newest deployment as new when there was no previous one', () => {
    expect(findNewDeployment(list, '')).toEqual({ id: 'new' });
    expect(findNewDeployment(list, undefined)).toEqual({ id: 'new' });
  });

  it('returns null for an empty list', () => {
    expect(findNewDeployment([], 'old')).toBeNull();
  });
});

describe('versionMatches', () => {
  it('passes when no version is expected', () => {
    expect(versionMatches('0.39.0', undefined)).toBe(true);
    expect(versionMatches('0.39.0', '')).toBe(true);
  });

  it('compares a release tag with the health version, ignoring the leading v', () => {
    expect(versionMatches('0.41.1', 'v0.41.1')).toBe(true);
    expect(versionMatches('0.41.1', '0.41.1')).toBe(true);
  });

  it('fails for the previous version or a missing version', () => {
    expect(versionMatches('0.41.0', 'v0.41.1')).toBe(false);
    expect(versionMatches(undefined, 'v0.41.1')).toBe(false);
  });
});
