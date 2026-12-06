// Pure helpers for scripts/wait-for-deployment.js and scripts/health-check.js (unit-tested in tests/server/deploy-checks.test.ts).

/** Railway CLI 5.x prints a bare array; older versions printed { data: [...] }. */
export function parseDeploymentList(json) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.data)) return json.data;
  return [];
}

/**
 * The list is newest first; the new deployment is the newest one that is not the one running before the deploy.
 * Known gap: with no previous id either, the newest deployment is taken even if it is the old build; the version
 * check in the health step is the backstop for that case.
 */
export function findCandidateDeployment(deployments, previousId) {
  const newest = deployments[0];
  return newest && newest.id !== previousId ? newest : null;
}

/**
 * Our deployment: by id when `railway up` told us the id (another deployment may be newer by then), otherwise the
 * newest one that is not the previous one. Null until Railway lists it.
 */
export function findDeployment(deployments, { id, previousId } = {}) {
  if (id) return deployments.find((deployment) => deployment.id === id) || null;
  return findCandidateDeployment(deployments, previousId);
}

/**
 * 'success' and 'failed' end the wait; a deployment that was removed, skipped or cancelled will never go live.
 * SLEEPING stays pending on purpose: production has sleepApplication=false, so a new deployment never sleeps before SUCCESS.
 */
export function deploymentOutcome(status) {
  if (status === 'SUCCESS') return 'success';
  if (['FAILED', 'CRASHED', 'REMOVED', 'SKIPPED', 'CANCELLED'].includes(status)) return 'failed';
  return 'pending';
}

/** True when no version is expected, or the health version equals the release tag (a leading "v" is ignored). */
export function versionMatches(actual, expected) {
  if (!expected) return true;
  return actual === expected.replace(/^v/, '');
}
