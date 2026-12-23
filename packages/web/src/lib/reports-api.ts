/**
 * Reports API client and React Query hooks
 * Provides hooks for generating and managing coaching insights
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CoachNotes } from "@shared/coach-notes";
import type { ResultNotesPatch, StoredResultNotes } from "@shared/result-notes";
import type { MetricResultNote, UnratedNote } from "@/types/report-types";

// ============================================================================
// API Response Types
// ============================================================================

interface GenerateInsightsResponse {
  insights: string;
  generatedAt: string;
  model: string;
}

interface UpdateInsightsResponse {
  id: string;
  coachingInsights: string;
  coachingInsightsGeneratedAt: string | null;
  coachingInsightsModel: string | null;
}

// ============================================================================
// API Client Functions
// ============================================================================

/**
 * Generate coaching insights for a report
 */
async function generateInsights(reportId: string): Promise<GenerateInsightsResponse> {
  const response = await fetch(`/api/reports/${reportId}/generate-insights`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Failed to generate insights");
  }

  return response.json();
}

/**
 * Update coaching insights for a report (manual edit)
 */
async function updateInsights(
  reportId: string,
  insights: string
): Promise<UpdateInsightsResponse> {
  const response = await fetch(`/api/reports/${reportId}/insights`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ coachingInsights: insights }),
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Failed to update insights");
  }

  return response.json();
}

/**
 * Save coach notes for the AI (an empty object clears them)
 */
async function updateCoachNotes(
  reportId: string,
  notes: CoachNotes
): Promise<{ coachNotes: CoachNotes | null; shareLocked?: boolean }> {
  const response = await fetch(`/api/reports/${reportId}/coach-notes`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(notes),
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Failed to save coach notes");
  }

  return response.json();
}

// ============================================================================
// React Query Hooks
// ============================================================================

/**
 * Hook to generate coaching insights for a report
 * Automatically updates the report cache on success
 */
export function useGenerateInsights(reportId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => generateInsights(reportId),
    onSuccess: (data) => {
      // Update the report cache with new insights (optimistic update)
      queryClient.setQueryData(["/api/reports", reportId], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          coachingInsights: data.insights,
          coachingInsightsGeneratedAt: data.generatedAt,
          coachingInsightsModel: data.model,
        };
      });

      // Invalidate reports list to update coachingInsightsGeneratedAt timestamp
      queryClient.invalidateQueries({ queryKey: ["/api/reports"] });
    },
  });
}

/**
 * Hook to update coaching insights for a report (manual edit)
 * Automatically updates the report cache on success
 */
export function useUpdateInsights(reportId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (insights: string) => updateInsights(reportId, insights),
    onSuccess: (data) => {
      // Update the report cache with edited insights (optimistic update)
      queryClient.setQueryData(["/api/reports", reportId], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          coachingInsights: data.coachingInsights,
          coachingInsightsGeneratedAt: data.coachingInsightsGeneratedAt,
          coachingInsightsModel: data.coachingInsightsModel,
        };
      });

      // Invalidate reports list to update coachingInsightsGeneratedAt timestamp
      queryClient.invalidateQueries({ queryKey: ["/api/reports"] });
    },
  });
}

/**
 * Hook to save coach notes for a report. Updates the report cache on success.
 */
export function useUpdateCoachNotes(reportId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (notes: CoachNotes) => updateCoachNotes(reportId, notes),
    onSuccess: (data) => {
      queryClient.setQueryData(["/api/reports", reportId], (old: any) =>
        old ? { ...old, coachNotes: data.coachNotes } : old
      );
    },
  });
}

/** The resolved notes of every metric, as the report data carries them */
export interface ResolvedNotes {
  resultNotes: Record<string, MetricResultNote>;
  unratedNotes: Record<string, UnratedNote>;
}

async function updateResultNotes(reportId: string, change: ResultNotesPatch): Promise<ResolvedNotes & { stored: StoredResultNotes | null }> {
  const response = await fetch(`/api/reports/${reportId}/result-notes`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(change),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Failed to save result note");
  }
  return response.json();
}

/**
 * Hook to save coach edits of the result notes of an individual report. The response carries the resolved notes
 * (stale handling included); the caller puts them into the report data it holds.
 */
export function useUpdateResultNotes(reportId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: ResultNotesPatch) => updateResultNotes(reportId, change),
    onSuccess: (data) => {
      queryClient.setQueryData(["/api/reports", reportId], (old: any) => (old ? { ...old, resultNotes: data.stored } : old));
    },
  });
}

/** Cache key of the unsaved AI drafts of one report's result notes ({ code: text }); the row editors read it. */
export const resultNoteDraftsKey = (reportId: string) => ["result-note-drafts", reportId] as const;

async function generateResultNoteDrafts(reportId: string): Promise<{ drafts: Record<string, string> }> {
  const response = await fetch(`/api/reports/${reportId}/result-notes/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: "{}",
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Failed to draft notes");
  }
  return response.json();
}

/** Asks the AI for result-note drafts. Nothing is saved: the drafts go to the cache for the coach to review. */
export function useGenerateResultNoteDrafts(reportId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => generateResultNoteDrafts(reportId),
    onSuccess: (data) => queryClient.setQueryData(resultNoteDraftsKey(reportId), data.drafts),
  });
}
