/**
 * Sprint form reviews (AM-FEAT-028): API client and React Query hooks.
 * The server decides who may see reviews: a 404 on the list means "not the athlete, and not a coach or admin of any of their organizations".
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SprintPhase } from "@shared/athlete-form-reviews";

export interface FormReviewRow {
  id: string;
  athleteId: string;
  organizationId: string;
  organizationName: string;
  authorId: string | null;
  authorName: string | null;
  eventId: string | null;
  eventName: string | null;
  /** null on an image-only review (AM-FEAT-035) */
  videoId: string | null;
  videoUrl: string | null;
  source: string;
  title: string;
  sprintPhase: SprintPhase | null;
  cue: string | null;
  drill: string | null;
  summary: string | null;
  mediaReleaseConfirmed: boolean;
  /** Calendar date, YYYY-MM-DD */
  reviewedOn: string;
  /** AM-FEAT-035: the training day the clip shows (YYYY-MM-DD), the device run on that day, and the report opt-in */
  sessionDate: string | null;
  runId: string | null;
  includeOnReports: boolean;
  /** AM-FEAT-035: a kinogram is on file (GET /api/athlete-form-reviews/:id/image) */
  hasImage: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FormReviewsResponse {
  reviews: FormReviewRow[];
  writableOrganizations: Array<{ id: string; name: string }>;
}

export interface FormReviewFields {
  /** AM-FEAT-035: omitted on an image-only create (with withImage); null on update removes the video */
  videoUrl?: string | null;
  title: string;
  reviewedOn: string;
  sprintPhase?: SprintPhase | null;
  cue?: string | null;
  drill?: string | null;
  summary?: string | null;
  eventId?: string | null;
  sessionDate?: string | null;
  runId?: string | null;
  includeOnReports?: boolean;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    ...init,
    // A FormData body sets its own multipart content type (with the boundary)
    headers: typeof init?.body === "string" ? { "Content-Type": "application/json" } : undefined,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    // The status lets the dialog tell a duplicate video (409) from other failures
    throw Object.assign(new Error(error.message || "Request failed"), { status: response.status });
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

export const formReviewsKey = (athleteId: string) => ["/api/athletes", athleteId, "form-reviews"] as const;

/** Form reviews of one athlete. An error (404) means the viewer may not see them. */
export function useFormReviews(athleteId: string | undefined) {
  return useQuery({
    queryKey: formReviewsKey(athleteId ?? ""),
    queryFn: () => request<FormReviewsResponse>(`/api/athletes/${athleteId}/form-reviews`),
    enabled: !!athleteId,
    retry: false,
  });
}

export function useCreateFormReview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ athleteId, ...fields }: FormReviewFields & { athleteId: string; organizationId: string; mediaReleaseConfirmed: true; withImage?: boolean }) =>
      request<{ review: FormReviewRow }>(`/api/athletes/${athleteId}/form-reviews`, { method: "POST", body: JSON.stringify(fields) }),
    onSuccess: (_data, vars) => queryClient.invalidateQueries({ queryKey: formReviewsKey(vars.athleteId) }),
  });
}

export function useUpdateFormReview(athleteId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...fields }: Partial<FormReviewFields> & { id: string }) =>
      request<{ review: FormReviewRow }>(`/api/athlete-form-reviews/${id}`, { method: "PATCH", body: JSON.stringify(fields) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: formReviewsKey(athleteId) }),
  });
}

export function useDeleteFormReview(athleteId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<void>(`/api/athlete-form-reviews/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: formReviewsKey(athleteId) }),
  });
}

/**
 * AM-FEAT-035 kinogram. The route checks access (the athlete, or a writer of the review's organization) and answers no-store;
 * `version` (the row's updatedAt) only changes the URL so a replaced image is fetched again.
 */
export const formReviewImageUrl = (id: string, version?: string) =>
  `/api/athlete-form-reviews/${id}/image${version ? `?v=${encodeURIComponent(version)}` : ""}`;

/** Upload or replace the kinogram (multipart field "file"). The global fetch wrapper adds the CSRF token. Rejects with the server message and status (413 / 400 / 503). */
export function uploadFormReviewImage(id: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  return request<{ hasImage: true }>(`/api/athlete-form-reviews/${id}/image`, { method: "POST", body });
}

/** Remove the kinogram. The server refuses (400) when the review has no video. */
export const deleteFormReviewImage = (id: string) => request<void>(`/api/athlete-form-reviews/${id}/image`, { method: "DELETE" });
