/** Coach sessions and locations (AM-FEAT-038): React Query hooks. Coaches and admins only; others, and everyone while Sessions is off, get 404. */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CoachSessionView, CoachSessionWeek, SessionCreateInput, SessionLocationInput, SessionLocationView, SessionUpdateInput,
} from "@shared/training-sessions";
import type { RepeatClash, RepeatCreateInput, RepeatDate, RepeatExtendInput } from "@shared/session-repeats";
import { apiClient, type ApiError } from "@/lib/api";

/** First part of the key of every list of sessions and every roster */
export const SESSIONS = "training-sessions";
const LOCATIONS = "session-locations";

/** week: any date in it; undefined is this week. weeks: that many, for the month view. Always reloaded: other coaches change the same sessions. */
export function useSessionWeek(organizationId: string | null, week: string | undefined, weeks?: number) {
  return useQuery({
    queryKey: [SESSIONS, organizationId, week, weeks],
    queryFn: () => apiClient.get<CoachSessionWeek>(`/organizations/${organizationId}/sessions`, { week, ...(weeks && { weeks }) }),
    enabled: !!organizationId,
    staleTime: 0,
    // The week and month buttons keep their place and the focus; never another organization's sessions, or a month as a week
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === organizationId && !previousQuery.queryKey[3] === !weeks ? previous : undefined,
  });
}

/** For the edit form, which is filled once: never from the cache */
export function useSession(id: string | undefined) {
  return useQuery({
    queryKey: ["training-session", id],
    queryFn: () => apiClient.get<CoachSessionView>(`/sessions/${id}`),
    enabled: !!id,
    gcTime: 0,
  });
}

export function useSessionMutation<Input, Output>(mutationFn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  // Also after a refusal: the page may show it as it was before someone else changed it
  return useMutation({ mutationFn, onSettled: () => queryClient.invalidateQueries({ queryKey: [SESSIONS] }) });
}

export const useCreateSession = (organizationId: string) =>
  useSessionMutation((input: SessionCreateInput) => apiClient.post<CoachSessionView[]>(`/organizations/${organizationId}/sessions`, input));
export const useUpdateSession = () =>
  useSessionMutation(({ id, ...input }: SessionUpdateInput & { id: string }) => apiClient.put<CoachSessionView>(`/sessions/${id}`, input));
export const useCancelSession = () => useSessionMutation(({ id, note }: { id: string; note: string }) =>
  apiClient.post<CoachSessionView>(`/sessions/${id}/cancel`, note.trim() ? { note } : {}));
export const useDeleteSession = () => useSessionMutation((id: string) => apiClient.delete<{ id: string }>(`/sessions/${id}`));

export const useCreateRepeat = (organizationId: string) =>
  useSessionMutation((input: RepeatCreateInput) => apiClient.post<CoachSessionView[]>(`/organizations/${organizationId}/session-repeats`, input));
export const useExtendRepeat = (id: string) =>
  useSessionMutation((input: RepeatExtendInput) => apiClient.post<CoachSessionView[]>(`/sessions/${id}/repeat/dates`, input));
export const useCancelRepeat = (id: string) => useSessionMutation(({ sessionIds, note }: { sessionIds: string[]; note: string }) =>
  apiClient.post<{ cancelled: number }>(`/sessions/${id}/repeat/cancel`, { sessionIds, ...(note.trim() && { note }) }));

/** Every date of the repeat this session is in, in time order; only itself when it does not repeat */
export function useRepeat(id: string | undefined) {
  return useQuery({ queryKey: [SESSIONS, "repeat", id], queryFn: () => apiClient.get<CoachSessionView[]>(`/sessions/${id}/repeat`), enabled: !!id, staleTime: 0 });
}

/** Other sessions at the same place and time. A help only: without an answer nothing is shown. */
export function useRepeatClashes(organizationId: string, dates: RepeatDate[]) {
  return useQuery({
    queryKey: ["session-clashes", organizationId, dates], // not under SESSIONS: the dates that were just created would clash with themselves
    gcTime: 0,
    queryFn: () => apiClient.post<RepeatClash[]>(`/organizations/${organizationId}/session-repeats/clashes`, { dates }),
    enabled: dates.length > 0,
  });
}

export function useSessionLocations(organizationId: string) {
  return useQuery({
    queryKey: [LOCATIONS, organizationId],
    queryFn: () => apiClient.get<SessionLocationView[]>(`/organizations/${organizationId}/session-locations`),
  });
}

/** Adds a location, or changes the one with this id */
export function useSaveLocation(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: SessionLocationInput & { id?: string }) =>
      id ? apiClient.put<SessionLocationView>(`/session-locations/${id}`, input)
        : apiClient.post<SessionLocationView>(`/organizations/${organizationId}/session-locations`, input),
    // Awaited, so the new location is in the list before it is chosen
    onSuccess: () => Promise.all([[LOCATIONS], [SESSIONS]].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
}

export function useRetireLocation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiClient.post<SessionLocationView>(`/session-locations/${id}/retire`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [LOCATIONS] }),
  });
}

/**
 * A change that first says what it does (make-up date, weekly time, repeat): check asks, save sends the same input with the planId
 * of the answer. When something changed in between, the new answer is shown and nothing is saved.
 */
export function useConfirmedChange<Input extends object, Plan extends { planId: string }>(url: string) {
  const change = useSessionMutation((input: Input & { planId?: string }) => apiClient.post<Plan>(url, input));
  const [asked, setAsked] = useState<{ input: Input; plan: Plan } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const failed = (input: Input) => (err: Error) => {
    const plan = (err as ApiError).details?.plan as Plan | undefined;
    setError(err.message);
    setAsked(plan ? { input, plan } : null);
  };
  return {
    plan: asked?.plan ?? null, error, isPending: change.isPending,
    check: (input: Input) => { setError(null); change.mutate(input, { onSuccess: (plan) => setAsked({ input, plan }), onError: failed(input) }); },
    save: (onSaved: () => void) => { setError(null); change.mutate({ ...asked!.input, planId: asked!.plan.planId }, { onSuccess: onSaved, onError: failed(asked!.input) }); },
    back: () => { setError(null); setAsked(null); },
  };
}
