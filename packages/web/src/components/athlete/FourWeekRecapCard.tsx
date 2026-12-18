/**
 * FourWeekRecapCard Component
 *
 * Rolling 4-week recap in plain sentences: test days and new PRs in the last 28 days, and the
 * best result per test compared with the best of the 28 days before.
 */

import { useMemo } from 'react';
import { CalendarRange } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { useMetricLabels } from '@/hooks/use-metric-labels';
import { isLowerBetterType } from '@shared/analytics-types';
import {
  describeChange,
  summarizeFourWeeks,
  GROWTH_NOTE,
  SNAPSHOT_NOTE,
} from '@/utils/athlete-dashboard-utils';

interface FourWeekRecapCardProps {
  measurements: Array<{ metric: string; value: string | number; date: string; units?: string | null }>;
  /** 'YYYY-MM-DD'; defaults to today in local time (tests pin it) */
  today?: string;
  /** Under 14 or unknown birth date: a lower result also gets the growth-spurt sentence. */
  isYouth?: boolean;
  /** The athlete profile has loaded, so isYouth is real. The growth-spurt sentence waits for it. */
  ageConfirmed?: boolean;
}

export function FourWeekRecapCard({ measurements, today, isYouth = false, ageConfirmed = false }: FourWeekRecapCardProps) {
  const { getLabel, getUnit, formats, types } = useMetricLabels();

  const summary = useMemo(
    () => summarizeFourWeeks(measurements.map((m) => ({ ...m, units: m.units ?? undefined })), types, today),
    [measurements, types, today],
  );

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const compared = summary ? summary.improved + summary.same + summary.lower : 0;
  const gain = summary?.biggestGain;

  return (
    <Card data-testid="four-week-recap-card">
      <CardHeader className="pb-2">
        <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
          <CalendarRange className="h-5 w-5 text-blue-600" aria-hidden="true" />
          Last 4 weeks
        </h2>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-gray-700">
        {!summary ? (
          <p data-testid="four-week-recap-empty" className="text-gray-500">
            No tests in the last 4 weeks.
          </p>
        ) : (
          <>
            <p data-testid="four-week-recap-summary" className="font-medium text-gray-900">
              You tested on {plural(summary.testDays, 'day')}.
              {summary.prCount > 0 && ` ${summary.prCount} new ${summary.prCount === 1 ? 'PR' : 'PRs'}.`}
            </p>
            <p data-testid="four-week-recap-compare">
              {compared > 0
                ? `Compared with the 4 weeks before: ${[
                    [summary.improved, 'better'],
                    [summary.same, 'about the same'],
                    [summary.lower, 'lower'],
                  ]
                    .filter(([n]) => n)
                    .map(([n, label]) => `${n} ${label}`)
                    .join(', ')}.`
                : 'No tests in the 4 weeks before to compare with.'}
            </p>
            {gain && (
              <p data-testid="four-week-recap-biggest-gain">
                Biggest gain: {getLabel(gain.metric)} (
                {describeChange(
                  gain.change,
                  gain.units || getUnit(gain.metric),
                  isLowerBetterType(gain.metric, types[gain.metric]),
                  formats[gain.metric],
                )}
                ).
              </p>
            )}
            {summary.lower > 0 && (
              <p data-testid="four-week-recap-note" className="text-xs text-gray-600">
                {isYouth && ageConfirmed ? `${SNAPSHOT_NOTE} ${GROWTH_NOTE}` : SNAPSHOT_NOTE}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
