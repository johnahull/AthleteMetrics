/**
 * One athlete's pause, waivers and safety info (AM-FEAT-038): React Query hooks. The server decides who sees what; a
 * 404 means Sessions is off or the viewer has no rights, and the UI shows nothing.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SafetyInfoInput, SessionAthleteView, SessionClearance, SessionStatusInput, WaiverMarkInput } from "@shared/session-athletes";
import { apiClient } from "@/lib/api";
import { SESSIONS } from "@/lib/training-sessions-api";

const infoKey = (athleteId: string) => [`/api/athletes/${athleteId}/session-info`];
const clearanceKey = (organizationId: string) => [`/api/organizations/${organizationId}/session-clearance`];

export function useSessionInfo(athleteId: string) {
  return useQuery({
    queryKey: infoKey(athleteId),
    queryFn: () => apiClient.get<{ organizations: SessionAthleteView[] }>(`/athletes/${athleteId}/session-info`),
    staleTime: 0, // a parent may have just changed the emergency contact
    retry: false,
  });
}

export function useSessionClearance(organizationId: string | null | undefined) {
  return useQuery({
    queryKey: clearanceKey(organizationId ?? ""),
    queryFn: () => apiClient.get<{ athletes: Array<{ athleteId: string; name: string; status: SessionClearance }> }>(`/organizations/${organizationId}/session-clearance`),
    enabled: !!organizationId,
    retry: false,
  });
}

export function useSessionAthleteMutations(organizationId: string, athleteId: string) {
  const queryClient = useQueryClient();
  const base = `/organizations/${organizationId}/athletes/${athleteId}`;
  // Also after an error: the server may hold something newer than what is shown
  const onSettled = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: infoKey(athleteId) }),
    queryClient.invalidateQueries({ queryKey: clearanceKey(organizationId) }),
    queryClient.invalidateQueries({ queryKey: [SESSIONS] }), // the roster flags
  ]);
  return {
    setStatus: useMutation({ mutationFn: (body: SessionStatusInput) => apiClient.patch(`${base}/session-status`, body), onSettled }),
    markWaiver: useMutation({ mutationFn: (body: WaiverMarkInput) => apiClient.post(`${base}/waivers`, body), onSettled }),
    voidWaiver: useMutation({ mutationFn: (id: string) => apiClient.post(`${base}/waivers/${id}/void`, {}), onSettled }),
    saveSafetyInfo: useMutation({
      mutationFn: (body: SafetyInfoInput & { updatedAt: string | null }) => apiClient.put(`${base}/safety-info`, body), onSettled,
    }),
  };
}
