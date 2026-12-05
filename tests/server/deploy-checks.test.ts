import { describe, it, expect } from 'vitest';
// @ts-expect-error plain ESM script helper, no type declarations
import { parseDeploymentList, findCandidateDeployment, findDeployment, deploymentOutcome, versionMatches } from '../../scripts/lib/deploy-checks.js';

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

describe('findCandidateDeployment', () => {
  const list = [{ id: 'new' }, { id: 'old' }];

  it('returns the newest deployment that is not the one running before the deploy', () => {
    expect(findCandidateDeployment(list, 'old')).toEqual({ id: 'new' });
  });

  it('returns null while the newest deployment is still the previous one', () => {
    expect(findCandidateDeployment([{ id: 'old' }], 'old')).toBeNull();
  });

  it('treats the newest deployment as new when there was no previous one', () => {
    expect(findCandidateDeployment(list, '')).toEqual({ id: 'new' });
    expect(findCandidateDeployment(list, undefined)).toEqual({ id: 'new' });
  });

  it('returns null for an empty list', () => {
    expect(findCandidateDeployment([], 'old')).toBeNull();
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

describe('findDeployment', () => {
  const list = [{ id: 'other' }, { id: 'ours' }, { id: 'old' }];

  it('finds our deployment by id even when another deployment is newer', () => {
    expect(findDeployment(list, { id: 'ours', previousId: 'old' })).toEqual({ id: 'ours' });
  });

  it('returns null until our deployment appears in the list', () => {
    expect(findDeployment([{ id: 'old' }], { id: 'ours', previousId: 'old' })).toBeNull();
  });

  it('falls back to the newest deployment that is not the previous one when the id is unknown', () => {
    expect(findDeployment(list, { id: '', previousId: 'old' })).toEqual({ id: 'other' });
    expect(findDeployment([{ id: 'old' }], { previousId: 'old' })).toBeNull();
  });
});

describe('deploymentOutcome', () => {
  it('is success only for SUCCESS', () => {
    expect(deploymentOutcome('SUCCESS')).toBe('success');
  });

  it.each(['FAILED', 'CRASHED', 'REMOVED', 'SKIPPED', 'CANCELLED'])('is failed for %s', (status) => {
    expect(deploymentOutcome(status)).toBe('failed');
  });

  it.each(['INITIALIZING', 'QUEUED', 'WAITING', 'BUILDING', 'DEPLOYING', 'REMOVING', 'SLEEPING', undefined])(
    'keeps waiting for %s',
    (status) => {
      expect(deploymentOutcome(status)).toBe('pending');
    },
  );
});
