/** Roster, check-in and attendance history (AM-FEAT-038): React Query hooks. Coaches and admins only; others get 404. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AttendanceEntry, BookingOverride, SessionMessageResult, SessionRoster } from "@shared/session-bookings";
import { apiClient } from "@/lib/api";
import { SESSIONS } from "@/lib/training-sessions-api";

const ATTENDANCE = "session-attendance";

/** Emails the families of everyone booked. The same messageId again sends nothing new. */
export function useMessageRoster(sessionId: string) {
  return useMutation({ mutationFn: (body: { messageId: string; message: string }) => apiClient.post<SessionMessageResult>(`/sessions/${sessionId}/messages`, body) });
}

/** Reloaded every minute: other coaches check in too, and check-in opens while the page is open */
export function useRoster(sessionId: string) {
  return useQuery({
    queryKey: [SESSIONS, "roster", sessionId],
    queryFn: () => apiClient.get<SessionRoster>(`/sessions/${sessionId}/roster`),
    staleTime: 0,
    refetchInterval: 60_000,
  });
}

export function useRosterMutations(sessionId: string) {
  const queryClient = useQueryClient();
  const base = `/sessions/${sessionId}`;
  // Awaited, so a button stays disabled until the list shows the result. Also after a refusal: the list may be old.
  const onSettled = () => Promise.all([[SESSIONS], [ATTENDANCE]].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  return {
    add: useMutation({ mutationFn: (body: { athleteId: string; accept: BookingOverride[] }) => apiClient.post<{ id: string }>(`${base}/bookings`, body), onSettled }),
    remove: useMutation({ mutationFn: (bookingId: string) => apiClient.post(`${base}/bookings/${bookingId}/remove`, {}), onSettled }),
    checkIn: useMutation({
      mutationFn: ({ bookingId, checkedIn }: { bookingId: string; checkedIn: boolean }) => apiClient.put(`${base}/bookings/${bookingId}/check-in`, { checkedIn }), onSettled,
    }),
    setDone: useMutation({ mutationFn: (done: boolean) => apiClient.put(`${base}/attendance-done`, { done }), onSettled }),
  };
}

export function useAttendance(organizationId: string, athleteId: string) {
  return useQuery({
    queryKey: [ATTENDANCE, organizationId, athleteId],
    queryFn: () => apiClient.get<{ entries: AttendanceEntry[] }>(`/organizations/${organizationId}/athletes/${athleteId}/session-attendance`),
    staleTime: 0,
  });
}
