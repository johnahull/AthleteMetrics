/**
 * LastSessionCard Component
 *
 * The athlete's newest test day in plain sentences: how many tests, and for each test
 * whether it was a new PR, better, about the same, or lower than that test's previous day.
 */

import { useMemo } from 'react';
import { Link } from 'wouter';
import { CalendarCheck } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { useMetricLabels } from '@/hooks/use-metric-labels';
import { formatValueWithUnit } from '@/lib/metrics';
import { isLowerBetterType } from '@shared/analytics-types';
import { formatMeasurement } from '@shared/duration-format';
import {
  describeChange,
  formatTestDay,
  summarizeLastSession,
  GROWTH_NOTE,
  SNAPSHOT_NOTE,
  type LastSessionMetric,
} from '@/utils/athlete-dashboard-utils';

interface LastSessionCardProps {
  measurements: Array<{ metric: string; value: string | number; date: string; units?: string | null }>;
  /** Under 14 or unknown birth date: a lower result also gets the growth-spurt sentence. */
  isYouth?: boolean;
}

export function LastSessionCard({ measurements, isYouth = false }: LastSessionCardProps) {
  const { getLabel, getUnit, formats, types } = useMetricLabels();

  const summary = useMemo(
    () => summarizeLastSession(measurements.map((m) => ({ ...m, units: m.units ?? undefined })), types),
    [measurements, types],
  );

  const sentence = (item: LastSessionMetric): string => {
    const label = getLabel(item.metric);
    const units = item.units || getUnit(item.metric);
    const change = (amount = item.change ?? 0) =>
      describeChange(amount, units, isLowerBetterType(item.metric, types[item.metric]), formats[item.metric]);
    // The PR amount is the gain over the earlier best, not over the previous test day
    if (item.isPR) return `New PR in ${label} (${change(item.prChange ?? 0)}).`;
    switch (item.status) {
      case 'better':
        return `${label}: better than last test (${change()}).`;
      case 'same':
        return `${label}: about the same as last test.`;
      case 'lower':
        return `${label}: lower than last test (${change()}).`;
      default: {
        const value = formats[item.metric]
          ? formatMeasurement(item.value, formats[item.metric])
          : formatValueWithUnit(String(Number(item.value.toFixed(2))), units);
        return `${label}: ${value}.`;
      }
    }
  };

  const hasLower = summary?.metrics.some((x) => x.status === 'lower') ?? false;

  return (
    <Card data-testid="last-session-card">
      <CardHeader className="pb-2">
        <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
          <CalendarCheck className="h-5 w-5 text-blue-600" aria-hidden="true" />
          Last session
        </h2>
      </CardHeader>
      <CardContent className="space-y-3">
        {!summary ? (
          <p data-testid="last-session-empty" className="text-sm text-gray-500">
            No verified results yet.
          </p>
        ) : (
          <>
            <p data-testid="last-session-summary" className="font-medium text-gray-900">
              {formatTestDay(summary.date)}: {summary.metrics.length} {summary.metrics.length === 1 ? 'test' : 'tests'}.
            </p>
            <ul className="space-y-1 text-sm text-gray-700">
              {summary.metrics.map((item) => (
                <li key={item.metric} data-testid={`last-session-${item.metric}`}>
                  {sentence(item)}
                </li>
              ))}
            </ul>
            {hasLower && (
              <p data-testid="last-session-note" className="text-xs text-gray-600">
                {isYouth ? `${SNAPSHOT_NOTE} ${GROWTH_NOTE}` : SNAPSHOT_NOTE}
              </p>
            )}
          </>
        )}
        <Link href="/my-measurements" className="inline-block text-sm text-blue-600 hover:underline">
          See all my results
        </Link>
      </CardContent>
    </Card>
  );
}
