// Pure helpers for scripts/wait-for-deployment.js and scripts/health-check.js (unit-tested in tests/server/deploy-checks.test.ts).

/** Railway CLI 5.x prints a bare array; older versions printed { data: [...] }. */
export function parseDeploymentList(json) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.data)) return json.data;
  return [];
}

/** The list is newest first; the new deployment is the newest one that is not the one running before the deploy. */
export function findNewDeployment(deployments, previousId) {
  const newest = deployments[0];
  return newest && newest.id !== previousId ? newest : null;
}

/** True when no version is expected, or the health version equals the release tag (a leading "v" is ignored). */
export function versionMatches(actual, expected) {
  if (!expected) return true;
  return actual === expected.replace(/^v/, '');
}
