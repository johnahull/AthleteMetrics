/** Compare runs across athletes (AM-FEAT-040): React Query hooks. The server answers 403 to anyone but a coach or org admin. */
import { useQuery } from '@tanstack/react-query';
import type { HeadToHeadResponse } from '@shared/run-comparison';
import { request } from '@/lib/request';

const base = (organizationId: string) => `/api/organizations/${organizationId}/run-comparison`;

export function useHeadToHead(organizationId: string | undefined, athleteIds: string[]) {
  const ids = [...athleteIds].sort().join(',');
  return useQuery({
    queryKey: ['run-comparison', organizationId, ids],
    queryFn: () => request<HeadToHeadResponse>(`${base(organizationId!)}?athleteIds=${encodeURIComponent(ids)}`),
    enabled: !!organizationId && athleteIds.length > 0,
  });
}
