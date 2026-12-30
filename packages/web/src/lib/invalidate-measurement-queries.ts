import type { QueryClient } from '@tanstack/react-query';

// First query-key element of everything computed from measurements
const PREFIXES = ['/api/measurements', '/api/analytics', '/api/dashboard', '/api/athletes', '/api/my/unified', '/api/search/global'];
const KEYS = ['measurements', 'analytics', 'athlete', 'athletes', 'last-set-context', 'calculation-preview', 'group-measurements',
  'athleteBenchmarkStatus', '/api/organizations/:orgId/athletes/:athleteId/benchmark-status', 'benchmarkTiers', 'sprint-fv'];

/** Call after any measurement create, edit or delete. */
export function invalidateMeasurementQueries(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey: [key] }) =>
      typeof key === 'string' && (KEYS.includes(key) || PREFIXES.some((p) => key.startsWith(p))),
  });
}
