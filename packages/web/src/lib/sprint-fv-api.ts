import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { STALE_TIME } from "@/lib/queryClient";
import { request } from "@/lib/request";

export interface EligibleSession {
  date: string;
  eventId: string | null;
  eventName: string | null;
  availableSplits: string[];
  hasWeight: boolean;
  profileExists: boolean;
  measurementIds: string[];
  duplicateSplits: number;
}

export interface SprintFvProfile {
  id: string;
  userId: string;
  submittedBy: string;
  organizationId: string | null;
  teamId: string | null;
  teamNameSnapshot: string | null;
  date: string;
  bodyMassKg: string;
  distanceUnit: string;
  splitTimesJson: Record<string, number>;
  sourceMeasurementIds: string[];
  weightMeasurementId: string | null;
  eventId: string | null;
  vmax: string | null;
  tau: string | null;
  f0Rel: string | null;
  v0: string | null;
  pmaxRel: string | null;
  fvSlope: string | null;
  rfPeak: string | null;
  drf: string | null;
  fitR2: string | null;
  fitResiduals: Array<{
    distance: number;
    observedTime: number;
    predictedTime: number;
    residual: number;
  }> | null;
  analysisJson: {
    parameterWarnings?: string[];
    classification: {
      classification: 'force-deficit' | 'velocity-deficit' | 'well-balanced';
      imbalancePercent: number;
      dominantQuality: 'force' | 'velocity' | 'balanced';
      trainingRecommendations: string[];
      explanation: string;
    };
    optimalGap: {
      optimalF0: number;
      optimalV0: number;
      optimalSlope: number;
      f0Gap: number;
      v0Gap: number;
      f0GapPercent: number;
      v0GapPercent: number;
      estimatedTimeImprovement: number;
      sprintDistanceM: number;
      recommendation: string;
    };
    accelerationProfile: {
      tau: number;
      timeTo90Pct: number;
      timeTo95Pct: number;
      accelerationPhaseM: number;
      tauRating: 'explosive' | 'fast' | 'average' | 'slow';
      trainingInsights: string[];
    };
    powerProfile: {
      pmaxRel: number;
      velocityAtPmax: number;
      rfPeak: number;
      rfPeakRating: 'excellent' | 'good' | 'average' | 'poor';
      drf: number;
      drfRating: 'excellent' | 'good' | 'average' | 'poor';
      trainingInsights: string[];
    };
    deltas?: {
      f0Delta: { absolute: number; percent: number; direction: string };
      v0Delta: { absolute: number; percent: number; direction: string };
      pmaxDelta: { absolute: number; percent: number; direction: string };
      slopeDelta: { absolute: number; percent: number; direction: string };
      rfPeakDelta: { absolute: number; percent: number; direction: string };
      drfDelta: { absolute: number; percent: number; direction: string };
      overallTrend: string;
      alerts: string[];
      daysBetweenSessions: number;
    };
  } | null;
  notes: string | null;
  createdAt: string;
}

export interface EligibleAthleteSummary {
  userId: string;
  eligibleSessionCount: number;
  latestDate: string;
}

// ─── Fetch Functions ────────────────────────────────────────────────────────

async function fetchEligibleSummary(orgId: string): Promise<EligibleAthleteSummary[]> {
  const data = await request<{ athletes: EligibleAthleteSummary[] }>(`/api/sprint-fv-profiles/eligible-summary/${encodeURIComponent(orgId)}`, {
    fallback: 'Failed to fetch eligible summary',
  });
  return data.athletes;
}

async function fetchEligibleSessions(userId: string): Promise<EligibleSession[]> {
  const data = await request<{ sessions: EligibleSession[] }>(`/api/sprint-fv-profiles/eligible/${encodeURIComponent(userId)}`, {
    fallback: 'Failed to fetch eligible sessions',
  });
  return data.sessions;
}

async function fetchAthleteProfiles(userId: string): Promise<{ profiles: SprintFvProfile[]; total: number }> {
  return request(`/api/sprint-fv-profiles/athlete/${encodeURIComponent(userId)}`, {
    fallback: 'Failed to fetch profiles',
  });
}

async function fetchOrgProfiles(orgId: string): Promise<{ profiles: SprintFvProfile[]; total: number }> {
  return request(`/api/sprint-fv-profiles/organization/${encodeURIComponent(orgId)}`, {
    fallback: 'Failed to fetch profiles',
  });
}

async function fetchProfile(id: string): Promise<SprintFvProfile> {
  return request(`/api/sprint-fv-profiles/${encodeURIComponent(id)}`, { fallback: 'Failed to fetch profile' });
}

async function generateProfile(data: {
  userId: string;
  date: string;
  eventId?: string;
  bodyMassLbsOverride?: number;
  notes?: string;
}): Promise<SprintFvProfile> {
  return request('/api/sprint-fv-profiles/generate', {
    method: 'POST',
    body: JSON.stringify(data),
    fallback: 'Failed to generate profile',
  });
}

async function deleteProfile(id: string): Promise<void> {
  return request(`/api/sprint-fv-profiles/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    fallback: 'Failed to delete profile',
  });
}

// ─── React Query Hooks ──────────────────────────────────────────────────────

export function useEligibleSummary(orgId: string | undefined | null) {
  return useQuery({
    queryKey: ['sprint-fv', 'eligible-summary', orgId],
    queryFn: () => fetchEligibleSummary(orgId!),
    enabled: !!orgId,
    staleTime: STALE_TIME.DEFAULT,
  });
}

export function useEligibleSessions(userId: string | undefined) {
  return useQuery({
    queryKey: ['sprint-fv', 'eligible', userId],
    queryFn: () => fetchEligibleSessions(userId!),
    enabled: !!userId,
    staleTime: STALE_TIME.DEFAULT,
  });
}

export function useSprintFvProfiles(userId: string | undefined) {
  return useQuery({
    queryKey: ['sprint-fv', 'profiles', userId],
    queryFn: () => fetchAthleteProfiles(userId!),
    enabled: !!userId,
    staleTime: STALE_TIME.DEFAULT,
  });
}

export function useOrgSprintFvProfiles(orgId: string | undefined) {
  return useQuery({
    queryKey: ['sprint-fv', 'org-profiles', orgId],
    queryFn: () => fetchOrgProfiles(orgId!),
    enabled: !!orgId,
    staleTime: STALE_TIME.DEFAULT,
  });
}

export function useSprintFvProfile(id: string | undefined) {
  return useQuery({
    queryKey: ['sprint-fv', 'profile', id],
    queryFn: () => fetchProfile(id!),
    enabled: !!id,
    staleTime: STALE_TIME.DEFAULT,
  });
}

export function useGenerateSprintFvProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: generateProfile,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sprint-fv'] });
    },
  });
}

export function useDeleteSprintFvProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteProfile,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sprint-fv'] });
    },
  });
}
