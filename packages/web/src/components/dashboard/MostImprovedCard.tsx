/**
 * MostImprovedCard - Display athletes with highest improvement percentages
 *
 * Features:
 * - Metric selector dropdown
 * - Display top 3-5 most improved athletes
 * - Improvement percentage with trend arrow (↑)
 * - Previous → Current value display
 * - Personal best indicator
 * - Click to navigate to athlete profile
 */

import { useState } from "react";
import { useLocation } from "wouter";
import { TrendingUp, Award, ArrowUp } from "lucide-react";
import { useMostImproved } from "@/hooks/useMostImproved";
import { useAvailableMetrics } from "@/hooks/use-available-metrics";
import { formatValueWithUnit } from "@/lib/metrics";
import { formatMeasurement } from "@shared/duration-format";
import type { TimeframePreset } from "@shared/dashboard-timeframe";
import { isRankableMetric } from "@shared/peer-comparison-exclusions";
import { RankingCard, RankingEmpty, RankingError, RankingMetricSelect } from "./RankingCard";

interface MostImprovedCardProps {
  organizationId: string;
  teamId?: string;
  timeframe?: TimeframePreset | 'custom' | 'all';
  dateFrom?: string;
  dateTo?: string;
  scopeLabel?: string;
}

export function MostImprovedCard({
  organizationId,
  teamId,
  timeframe = "30d",
  dateFrom,
  dateTo,
  scopeLabel,
}: MostImprovedCardProps) {
  const [, setLocation] = useLocation();

  // Get available metrics
  const { metrics: availableMetrics, isLoading: metricsLoading } = useAvailableMetrics();
  // Only metrics athletes can be ranked on; the server rejects tracking, Movement Quality and custom metrics here (issue #805)
  const metrics = availableMetrics.filter((m) => !m.isCustom && isRankableMetric(m.code, m.metricType));

  // State for selected metric
  const [selectedMetric, setSelectedMetric] = useState<string>("");

  // Set default metric when metrics load
  const effectiveMetric = selectedMetric || metrics[0]?.code || "";

  // Fetch most improved data
  const {
    data: mostImprovedData,
    isLoading: mostImprovedLoading,
    error,
    refetch,
  } = useMostImproved({
    organizationId,
    metric: effectiveMetric,
    teamId,
    timeframe,
    dateFrom,
    dateTo,
    limit: 5,
  });

  const shownMetric = metrics.find((m) => m.code === (mostImprovedData?.metric || effectiveMetric));

  const isLoading = metricsLoading || mostImprovedLoading;
  const improvements = mostImprovedData?.improvements || [];
  const improvedUnit = metrics.find((m) => m.code === (mostImprovedData?.metric || effectiveMetric))?.unit ?? '';

  // Handle athlete click
  const handleAthleteClick = (athleteId: string) => {
    setLocation(`/users/${athleteId}`);
  };

  // Loading state
  if (isLoading) {
    return (
      <RankingCard title="Most Improved" testId="most-improved-loading">
        <div className="space-y-3">
          {/* Metric selector skeleton */}
          <div className="h-10 bg-gray-200 rounded w-48 animate-pulse mb-4"></div>

          {/* Improvements skeleton */}
          {[...Array(5)].map((_, i) => (
            <div key={i} className="flex items-center gap-x-3 animate-pulse">
              <div className="w-10 h-10 bg-gray-200 rounded"></div>
              <div className="flex-1">
                <div className="h-4 bg-gray-200 rounded w-32 mb-2"></div>
                <div className="h-3 bg-gray-200 rounded w-24"></div>
              </div>
              <div className="h-4 bg-gray-200 rounded w-16"></div>
            </div>
          ))}
        </div>
      </RankingCard>
    );
  }

  // Error state
  if (error) {
    return (
      <RankingCard title="Most Improved" testId="most-improved-error">
        <RankingError message="Failed to load improvements" onRetry={() => refetch()} />
      </RankingCard>
    );
  }

  const toolbar = (
    <div className="mb-4">
      <RankingMetricSelect metrics={metrics} value={effectiveMetric} onChange={setSelectedMetric} />
    </div>
  );

  // Empty state
  if (improvements.length === 0) {
    return (
      <RankingCard title="Most Improved" scopeLabel={scopeLabel} testId="most-improved-empty">
        {toolbar}

        <RankingEmpty
          icon={<TrendingUp className="h-12 w-12 text-gray-400 mb-3" />}
          title="No improvements found"
          hint="Athletes need at least 2 measurements to track improvement"
        />
      </RankingCard>
    );
  }

  return (
    <RankingCard title="Most Improved" scopeLabel={scopeLabel}>
      {toolbar}

      {/* Improvements list */}
      <div className="space-y-2">
        {improvements.map((entry) => (
          <div
            key={entry.athleteId}
            className="flex items-center gap-x-3 p-3 rounded-lg hover:bg-gray-50 transition-colors cursor-pointer"
            onClick={() => handleAthleteClick(entry.athleteId)}
          >
            {/* Improvement indicator */}
            <div className="w-10 h-10 rounded-full flex items-center justify-center bg-green-100">
              <ArrowUp className="h-5 w-5 text-green-700" />
            </div>

            {/* Athlete info */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium text-gray-900 truncate">
                  {entry.athleteName}
                </p>
                {entry.hasPersonalBest && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800">
                    <Award className="h-3 w-3 mr-1" />
                    PB
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs text-gray-500">
                {entry.teamName && <span>{entry.teamName}</span>}
                {entry.teamName && <span>•</span>}
                <span>
                  {shownMetric?.displayFormat === "duration"
                    ? `${formatMeasurement(entry.previousValue, shownMetric)} → ${formatMeasurement(entry.currentValue, shownMetric)}`
                    : <>{formatValueWithUnit(entry.previousValue, improvedUnit)} → {formatValueWithUnit(entry.currentValue, improvedUnit)}</>}
                </span>
              </div>
            </div>

            {/* Improvement percentage */}
            <div className="flex items-center gap-1">
              <span className="text-sm font-semibold text-green-700">
                {entry.improvementPercent.toFixed(2)}%
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Footer with total athletes */}
      {mostImprovedData && mostImprovedData.totalAthletes > 0 && (
        <div className="mt-4 pt-4 border-t border-gray-200">
          <div className="flex items-center justify-center text-sm text-gray-500">
            <TrendingUp className="h-4 w-4 mr-2" />
            <span>
              {mostImprovedData.totalAthletes} athletes with improvement tracked
            </span>
          </div>
        </div>
      )}
    </RankingCard>
  );
}
