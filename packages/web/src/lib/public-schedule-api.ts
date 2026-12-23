import { useQuery } from "@tanstack/react-query";
import type { PublicScheduleView } from "@shared/public-schedule";
import { apiClient } from "@/lib/api";

/** An organization's public schedule (AM-FEAT-038). Works signed out; a 404 means there is no such page. */
export const usePublicSchedule = (slug: string) => useQuery({
  queryKey: ["public-schedule", slug],
  queryFn: () => apiClient.get<PublicScheduleView>(`/public/schedules/${encodeURIComponent(slug)}`),
  staleTime: 0,
  retry: false,
});

export const publicScheduleUrl = (slug: string) => `${window.location.origin}/schedule/${slug}`;
