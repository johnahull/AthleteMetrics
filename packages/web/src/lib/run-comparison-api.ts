/** Compare runs across athletes (AM-FEAT-040): React Query hooks. The server answers 403 to anyone but a coach or org admin. */
import { useQuery } from '@tanstack/react-query';
import type { FlyBoardResponse, HeadToHeadResponse, ScatterResponse } from '@shared/run-comparison';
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

export function useFlyBoard(organizationId: string, unit: 'YD' | 'M', teamId: string | undefined, date: string | undefined) {
  const query = new URLSearchParams({ unit, ...(teamId ? { teamId } : {}), ...(date ? { date } : {}) }).toString();
  return useQuery({
    queryKey: ['run-comparison', organizationId, 'fly', query],
    queryFn: () => request<FlyBoardResponse>(`${base(organizationId)}/fly?${query}`),
  });
}

export function useTeamOptions(organizationId: string) {
  const { data } = useQuery({
    queryKey: ['teams', organizationId],
    queryFn: () => request<Array<{ id: string; name: string }>>(`/api/teams?organizationId=${encodeURIComponent(organizationId)}`),
  });
  return [['all', 'All athletes'], ...(data ?? []).map(t => [t.id, t.name])] as [string, string][];
}

export function useScatter(organizationId: string, teamId: string | undefined, runIn: number) {
  const query = new URLSearchParams({ runIn: String(runIn), ...(teamId ? { teamId } : {}) }).toString();
  return useQuery({
    queryKey: ['run-comparison', organizationId, 'scatter', query],
    queryFn: () => request<ScatterResponse>(`${base(organizationId)}/scatter?${query}`),
  });
}
