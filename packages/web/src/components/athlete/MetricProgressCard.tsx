/**
 * MetricProgressCard Component
 *
 * Displays sparkline chart for a specific performance metric with:
 * - Last 10 measurements as a sparkline chart
 * - Trend vs the previous test day: better, about the same, or lower than last test
 * - Badge text carries the meaning; color only supports it
 * - Comparison text naming the change and the previous test date
 * - Current value and best value prominently displayed
 * - Where the best result stands (tier, peer percentile, or above/below average under 14) and "Set as goal"
 */

import React, { useMemo, useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardFooter } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TrendingUp, TrendingDown, Minus, Trophy } from 'lucide-react';
import confetti from 'canvas-confetti';
import { Line } from 'react-chartjs-2';
import type { TooltipItem } from 'chart.js';
import {
  calculateMetricTrend,
  getSparklineData,
  getBestValue,
  type TrendDirection,
} from '@/utils/metric-trend-utils';
import { filterBestPerDate, formatTestDay, noiseBand, todayYmd } from '@/utils/athlete-dashboard-utils';
import { nextTierCaption } from '@/components/charts/tier-progress-utils';
import { getPercentileLabel } from '@/hooks/usePeerComparison';
import type { MetricStanding } from '@/hooks/useAthleteMetricStanding';
import { Button } from '@/components/ui/button';
import { Link } from 'wouter';
import { format, subMonths } from 'date-fns';
import { MetricContextTooltip } from './MetricContextTooltip';
import { AthleteMetricExplanation } from './AthleteMetricExplanation';
import { MetricHistoryDialog } from './MetricHistoryDialog';
import type { HistoryRow } from '@/utils/metric-history';
import { isLowerBetter } from '@/constants/metrics';
import { useMetricLabels } from '@/hooks/use-metric-labels';
import { toCalendarDate } from '@/utils/date-utils';
import { formatValueWithUnit } from '@/lib/metrics';
import type { MetricExplanation } from '@shared/metric-explanations';
import { formatMeasurement } from '@shared/duration-format';

// Chart.js is already registered globally in App.tsx via chart-setup.ts

/** HistoryRow carries the extra fields (paired inputs, notes, event) the history panel reads */
type Measurement = HistoryRow;

interface PersonalRecord {
  metric: string;
  displayName: string;
  value: number;
  units: string;
  date: string;
  isRecent: boolean; // Within 7 days
  improvement: number | null;
  improvementText: string | null;
}

interface MetricProgressCardProps {
  metric: string;
  displayName: string;
  measurements: Measurement[];
  units: string;
  personalRecord?: PersonalRecord | null;
  showConfetti?: boolean;
  isDerived?: boolean;
  dependentMetrics?: string[];
  /** Map of metric code → human label, used to render the derived-metric footer. */
  dependentMetricLabels?: Record<string, string>;
  explanation?: MetricExplanation;
  /** 'tracking' metrics have no better/worse direction, so no trend is shown. */
  metricType?: 'lower_is_better' | 'higher_is_better' | 'tracking';
  /** Under 14 or unknown birth date: a lower result also gets the growth-spurt sentence. */
  isYouth?: boolean;
  /** Where the best verified result stands; under 14 only an 'average' standing is shown */
  standing?: MetricStanding;
  /** The athlete profile has loaded, so isYouth is real. The growth-spurt sentence waits for it. */
  ageConfirmed?: boolean;
  /** Every metric's rows, for the history panel's "Also tested this day" */
  allMeasurements?: HistoryRow[];
  /** History panel only: the athlete is under 14 or has no birth date (coach pages do not pass isYouth) */
  showGrowthNote?: boolean;
}

export function MetricProgressCard({
  metric,
  displayName,
  measurements,
  units,
  personalRecord,
  showConfetti = true,
  isDerived = false,
  dependentMetrics = [],
  dependentMetricLabels,
  explanation,
  metricType,
  isYouth = false,
  standing,
  ageConfirmed = false,
  allMeasurements,
  showGrowthNote = false,
}: MetricProgressCardProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const confettiTriggered = useRef(false);
  const { getLabel: getMetricLabel, formats } = useMetricLabels();
  const durationFormat = formats[metric];
  const isTracking = metricType === 'tracking';
  // The metric list knows new and custom metrics; the built-in list is the fallback
  const lowerIsBetter = isLowerBetter(metric, metricType);

  // Trigger confetti for recent PRs
  useEffect(() => {
    if (showConfetti && !isTracking && !confettiTriggered.current && personalRecord?.isRecent) {
      confettiTriggered.current = true;
      try {
        confetti({
          particleCount: 50,
          spread: 60,
          origin: { y: 0.7 },
          colors: ['#10b981', '#3b82f6', '#8b5cf6', '#f59e0b'],
        });
      } catch (error) {
        console.warn('Failed to trigger confetti:', error);
      }
    }
  }, [showConfetti, personalRecord, isTracking]);

  // Filter to best measurement per date for sparkline and trend
  const filteredMeasurements = useMemo(
    () => filterBestPerDate(measurements, lowerIsBetter),
    [measurements, lowerIsBetter]
  );

  // Calculate trend data using filtered measurements
  const trendData = useMemo(
    () =>
      metricType === 'tracking'
        ? null
        : calculateMetricTrend(filteredMeasurements, metric, metricType, { units, format: durationFormat, isYouth: isYouth && ageConfirmed }),
    [filteredMeasurements, metric, metricType, units, durationFormat, isYouth, ageConfirmed]
  );

  // Get sparkline data (last 10 measurements, filtered to best per date)
  const sparklineData = useMemo(
    () => getSparklineData(filteredMeasurements, 10),
    [filteredMeasurements]
  );

  // Get current value from filtered measurements (most recent best)
  const currentValue = useMemo(() => {
    if (filteredMeasurements.length === 0) return null;
    const sorted = [...filteredMeasurements].sort(
      (a, b) => String(b.date).slice(0, 10).localeCompare(String(a.date).slice(0, 10))
    );
    return parseFloat(String(sorted[0].value));
  }, [filteredMeasurements]);

  // Find the most-recent UNFILTERED measurement to access paired-input metadata
  // (filteredMeasurements collapses by date and may pick a different one).
  const mostRecentMeasurement = useMemo(() => {
    if (measurements.length === 0) return null;
    const sorted = [...measurements].sort(
      (a, b) => String(b.date).slice(0, 10).localeCompare(String(a.date).slice(0, 10))
    );
    return sorted[0];
  }, [measurements]);

  // Best-in-last-90-days: client-side comparison from already-fetched history.
  // Promoted from Phase 2 during design review — coaches care about recent PRs.
  const isBestInLast90Days = useMemo(() => {
    if (!mostRecentMeasurement || isTracking) return false;
    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

    // The badge represents "best in the last 90 days" — if the most-recent
    // measurement is itself older than 90 days, there is no recent activity
    // to be "best of." Without this guard, the every() loop would skip every
    // out-of-window measurement and return true vacuously, rendering the
    // badge for stale data.
    const mostRecentDate = new Date(mostRecentMeasurement.date);
    if (mostRecentDate < ninetyDaysAgo) return false;

    const currentNum = parseFloat(String(mostRecentMeasurement.value));
    return measurements.every((m) => {
      const mDate = new Date(m.date);
      if (mDate < ninetyDaysAgo) return true;
      if (m === mostRecentMeasurement) return true;
      const mNum = parseFloat(String(m.value));
      return lowerIsBetter ? currentNum <= mNum : currentNum >= mNum;
    });
  }, [measurements, lowerIsBetter, mostRecentMeasurement, isTracking]);

  const bestValue = useMemo(
    () => getBestValue(measurements, metric, metricType),
    [measurements, metric, metricType]
  );

  // Handle empty measurements
  if (measurements.length === 0) {
    return (
      <Card data-testid="metric-progress-card">
        <CardHeader>
          <AthleteMetricExplanation
            code={metric}
            explanation={explanation}
            fallbackLabel={displayName}
            metricType={metricType}
          />
        </CardHeader>
        <CardContent>
          <div
            data-testid="no-measurements"
            className="text-center py-8 text-gray-500"
          >
            No measurements yet
          </div>
        </CardContent>
      </Card>
    );
  }

  // Under 14 / unknown age: above or below average only, never tier names or percentiles
  // An 'average' standing is for under 14 only; 14+ deliberately does not show it (tiers / percentile instead)
  const shownStanding = standing && (isYouth ? standing.kind === 'average' : standing.kind !== 'average') ? standing : undefined;

  function renderStanding() {
    if (!shownStanding) return null;
    let text: string;
    if (shownStanding.kind === 'average') {
      text = `${shownStanding.status === 'at_or_better' ? 'Above' : 'Below'} average for your age`;
    } else if (shownStanding.kind === 'peer') {
      const label = getPercentileLabel(shownStanding.percentile);
      text = `${label.label}: ${label.message}`;
    } else {
      text = `${shownStanding.comparison.tierName}, ${nextTierCaption(shownStanding.comparison, units, durationFormat)}`;
    }
    const { bestDate } = shownStanding;
    const old = bestDate != null && bestDate.slice(0, 10) < format(subMonths(new Date(), 6), 'yyyy-MM-dd');
    const prefix = bestDate ? `Based on your best result (${formatTestDay(bestDate)}${old ? ', over 6 months old' : ''}): ` : '';
    // Goal only when the next tier is further away than the test's noise band
    const target = shownStanding.kind === 'tier' && !shownStanding.comparison.isBestTier ? shownStanding.nextTierBoundary : null;
    const showGoal = target != null && shownStanding.kind === 'tier'
      && Math.abs(target - shownStanding.bestValue) > noiseBand(metric, shownStanding.bestValue, units);
    return (
      <div className="mt-2 flex items-center justify-between gap-2 flex-wrap">
        <p data-testid="standing-line" className="text-sm text-gray-700">{prefix}{text}</p>
        {showGoal && (
          <Button asChild size="sm" variant="outline">
            <Link href={`/my-goals?${new URLSearchParams({ metric, target: String(target) })}`}>Set as goal</Link>
          </Button>
        )}
      </div>
    );
  }

  // Sparkline chart configuration
  const chartData = {
    labels: Array(sparklineData.length).fill(''),
    datasets: [
      {
        data: sparklineData,
        borderColor: getTrendColor(trendData?.trend),
        borderWidth: 2,
        fill: false,
        pointRadius: 0,
        pointHoverRadius: 3,
        tension: 0.4,
      },
    ],
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: false,
      },
      tooltip: {
        enabled: true,
        callbacks: {
          label: (context: TooltipItem<'line'>) =>
            durationFormat && context.parsed.y != null
              ? formatMeasurement(context.parsed.y, durationFormat)
              : formatValueWithUnit(context.parsed.y ?? '', units),
        },
      },
    },
    scales: {
      x: {
        display: false,
      },
      y: {
        display: false,
      },
    },
  };

  const today = todayYmd();

  return (
    <Card
      data-testid="metric-progress-card"
      data-last-test-date={measurements.reduce((latest, m) => {
        const day = String(m.date).slice(0, 10);
        return day > latest && day <= today ? day : latest;
      }, '')}
      className="hover:shadow-md transition-shadow"
      aria-label={`${displayName} performance progress card`}
    >
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            <AthleteMetricExplanation
              code={metric}
              explanation={explanation}
              fallbackLabel={displayName}
              metricType={metricType}
              titleSuffix={
                isDerived ? (
                  <Badge variant="outline" className="text-xs">fx</Badge>
                ) : undefined
              }
            />
          </div>
          {trendData && (
            <Badge
              data-testid="trend-badge"
              aria-label={`Performance trend: ${trendData.badgeText}`}
              className={`${getTrendBadgeColor(trendData.trend)} text-white`}
            >
              <span className="flex items-center gap-1">
                {getTrendIcon(trendData.trend)}
                <span>{trendData.badgeText}</span>
              </span>
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {/* Current and PR Values */}
        <div className="mb-4">
          <div className="flex items-baseline gap-2 mb-2 flex-wrap">
            <span className="text-sm text-gray-600">Current:</span>
            <MetricContextTooltip
              metric={metric}
              value={currentValue ?? 0}
              compact
              metricType={metricType}
            >
              <span
                data-testid="current-value"
                className="text-2xl sm:text-3xl font-bold text-gray-900"
              >
                {durationFormat && currentValue != null
                  ? formatMeasurement(currentValue, durationFormat)
                  : currentValue == null
                    ? undefined
                    : formatValueWithUnit(currentValue.toFixed(2), units)}
              </span>
            </MetricContextTooltip>
            {/* Platform-wide convention: small "est." chip on every isCalculated measurement.
                Distinguishes computed values (1RM estimate, derived metrics) from raw measured values. */}
            {mostRecentMeasurement?.isCalculated && (
              <span
                data-testid="est-chip"
                className="text-[10px] uppercase tracking-wider text-gray-500 bg-gray-200 px-1.5 py-0.5 rounded"
                title="Estimated value (computed from inputs)"
              >
                est.
              </span>
            )}
            {isBestInLast90Days && measurements.length > 1 && (
              <Badge
                data-testid="best-90d-badge"
                className="bg-emerald-600 text-white text-xs"
                aria-label="Best result in the last 90 days"
              >
                ↑ Best in last 90d
              </Badge>
            )}
          </div>

          {/* Paired-input source context: e.g., "3 reps @ 315 lbs" — secondary muted text.
              Renders below the headline value, never dominating it.
              Only renders when sourceValues has BOTH load and reps — falling back
              to measurement.value would be wrong since value is the COMPUTED 1RM,
              not the original load. Custom formulas using different variable names
              would silently render misleading data; better to omit the line. */}
          {mostRecentMeasurement?.auxiliaryValue !== undefined &&
            mostRecentMeasurement?.auxiliaryValue !== null &&
            mostRecentMeasurement?.calculationMetadata?.sourceValues &&
            typeof mostRecentMeasurement.calculationMetadata.sourceValues.load === 'number' &&
            typeof mostRecentMeasurement.calculationMetadata.sourceValues.reps === 'number' && (
              <p
                data-testid="paired-source-context"
                className="text-sm text-gray-500 ml-0 sm:ml-12 mb-1"
              >
                {mostRecentMeasurement.calculationMetadata.sourceValues.reps}
                {' reps @ '}
                {mostRecentMeasurement.calculationMetadata.sourceValues.load}
                {' '}
                {units}
              </p>
            )}

          {/* PR Display - uses personalRecord if available, otherwise bestValue.
              Hidden for tracking metrics: they have no "best" direction. */}
          {!isTracking && (personalRecord?.value != null || bestValue != null) && (
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <Trophy className="h-4 w-4 text-yellow-600" />
              <span className="text-sm text-gray-600">PR:</span>
            </div>
            <MetricContextTooltip
              metric={metric}
              value={personalRecord?.value ?? bestValue ?? 0}
              compact
              metricType={metricType}
            >
              <span
                data-testid="pr-value"
                className="text-xl font-semibold text-yellow-700"
              >
                {durationFormat && (personalRecord?.value ?? bestValue) != null
                  ? formatMeasurement((personalRecord?.value ?? bestValue)!, durationFormat)
                  : formatValueWithUnit(personalRecord?.value?.toFixed(2) ?? bestValue?.toFixed(2) ?? '', units)}
              </span>
            </MetricContextTooltip>
            {personalRecord && toCalendarDate(personalRecord.date) && (
              <span className="text-xs text-gray-500">
                ({toCalendarDate(personalRecord.date)?.toLocaleDateString()})
              </span>
            )}
            {personalRecord?.isRecent && !isTracking && (
              <Badge
                data-testid="new-pr-badge"
                className="bg-green-500 text-white text-xs"
              >
                New PR!
              </Badge>
            )}
          </div>
          )}

          {/* Improvement text */}
          {personalRecord?.improvementText && !isTracking && (
            <p className="text-sm text-green-600 font-medium mt-1 ml-6">
              {personalRecord.improvementText}
            </p>
          )}
        </div>

        {/* Sparkline Chart */}
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          aria-label={`View ${displayName} history`}
          className="mb-3 block w-full rounded-md border border-transparent p-1 text-sm text-blue-700 hover:border-blue-300 hover:bg-blue-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span data-testid="sparkline-container" className="block h-24" aria-hidden="true">
            <Line data={chartData} options={chartOptions} />
          </span>
          View history →
        </button>
        {historyOpen && (
          <MetricHistoryDialog
            open
            onOpenChange={setHistoryOpen}
            metric={metric}
            displayName={displayName}
            units={units}
            metricType={metricType}
            measurements={measurements}
            allMeasurements={allMeasurements}
            currentValue={currentValue}
            prValue={isTracking ? null : personalRecord?.value ?? bestValue}
            prDate={personalRecord?.date}
            showGrowthNote={showGrowthNote}
          />
        )}

        {/* Comparison Text */}
        {trendData && (
          <p
            data-testid="comparison-text"
            className={`text-sm font-medium ${getTrendTextColor(trendData.trend)}`}
            aria-live="polite"
          >
            {trendData.comparisonText}
          </p>
        )}
        {trendData?.note && (
          <p data-testid="trend-note" className="text-xs text-gray-600 mt-1">
            {trendData.note}
          </p>
        )}
        {renderStanding()}
      </CardContent>
      {isDerived && dependentMetrics.length > 0 && (
        <CardFooter className="pt-2 pb-3 text-xs text-muted-foreground border-t">
          Calculated from: {dependentMetrics.map(m => dependentMetricLabels?.[m] ?? getMetricLabel(m)).join(', ')}
        </CardFooter>
      )}
    </Card>
  );
}

/**
 * Get trend icon component
 */
function getTrendIcon(trend: TrendDirection | undefined) {
  if (!trend) return null;

  switch (trend) {
    case 'better':
      return <TrendingUp data-testid="trend-icon-better" className="h-4 w-4" aria-hidden="true" />;
    case 'lower':
      return <TrendingDown data-testid="trend-icon-lower" className="h-4 w-4" aria-hidden="true" />;
    case 'same':
      return <Minus data-testid="trend-icon-same" className="h-4 w-4" aria-hidden="true" />;
  }
}

/**
 * Get badge background color for trend
 */
function getTrendBadgeColor(trend: TrendDirection | undefined): string {
  if (!trend) return 'bg-gray-500';

  switch (trend) {
    // White text on each: green-700 4.95:1, amber-700 5.0:1, slate-600 7.6:1 (WCAG AA needs 4.5:1)
    case 'better':
      return 'bg-green-700';
    case 'same':
      return 'bg-amber-700';
    case 'lower':
      return 'bg-slate-600'; // Neutral, not alarm red: one lower test is often noise
  }
}

/**
 * Get text color for trend
 */
function getTrendTextColor(trend: TrendDirection | undefined): string {
  if (!trend) return 'text-gray-600';

  switch (trend) {
    // On white: green-700 4.95:1, amber-700 5.0:1, slate-700 10.4:1
    case 'better':
      return 'text-green-700';
    case 'same':
      return 'text-amber-700';
    case 'lower':
      return 'text-slate-700';
  }
}

/**
 * Get chart line color for trend
 */
function getTrendColor(trend: TrendDirection | undefined): string {
  if (!trend) return '#6b7280'; // gray

  switch (trend) {
    case 'better':
      return '#10b981'; // green
    case 'same':
      return '#f59e0b'; // yellow
    case 'lower':
      return '#64748b'; // slate
  }
}
