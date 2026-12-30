/** The family's schedule, booking and My sessions (AM-FEAT-038): React Query hooks. A 404 means there is nothing for this account. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FamilyBookings, FamilySchedule } from "@shared/family-sessions";
import type { BookingReply } from "@shared/session-bookings";
import { apiClient } from "@/lib/api";

const FAMILY_SESSIONS = "family-sessions";

/** Whether the menu shows the family's sessions */
export function useFamilySessionAccess(enabled: boolean) {
  return useQuery({
    queryKey: ["family-session-access"],
    queryFn: () => apiClient.get<{ available: boolean }>("/my/session-access"),
    enabled,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

// staleTime 0: other families book the same sessions
const useFamilyQuery = <T>(path: string) => useQuery({
  queryKey: [FAMILY_SESSIONS, path], queryFn: () => apiClient.get<T>(path), staleTime: 0, retry: false,
});
export const useFamilySchedule = () => useFamilyQuery<FamilySchedule>("/my/session-schedule");
/** The same view with only this session */
export const useFamilySession = (id: string) => useFamilyQuery<FamilySchedule>(`/my/sessions/${id}`);
export const useFamilyBookings = () => useFamilyQuery<FamilyBookings>("/my/session-bookings");

export function useFamilyBookingMutations() {
  const queryClient = useQueryClient();
  // Also after an error: a refusal means something changed since the page loaded
  const onSettled = () => queryClient.invalidateQueries({ queryKey: [FAMILY_SESSIONS] });
  return {
    book: useMutation({ mutationFn: ({ sessionId, athleteId }: { sessionId: string; athleteId: string }) => apiClient.post(`/my/sessions/${sessionId}/bookings`, { athleteId }), onSettled }),
    cancel: useMutation({ mutationFn: (bookingId: string) => apiClient.post(`/my/session-bookings/${bookingId}/cancel`, {}), onSettled }),
  };
}

/** Saves one answer, then waits for the new state; also after an error, because something may have changed. For ReplyButtons. */
export function useSaveReply() {
  const queryClient = useQueryClient();
  return async ({ bookingId, startsAt }: { bookingId: string; startsAt: string }, reply: BookingReply) => {
    try {
      await apiClient.post(`/my/session-bookings/${bookingId}/reply`, { reply, startsAt });
    } finally {
      await queryClient.invalidateQueries({ queryKey: [FAMILY_SESSIONS] });
    }
  };
}
