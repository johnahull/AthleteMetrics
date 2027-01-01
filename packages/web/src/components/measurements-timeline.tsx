import { Calendar, TrendingUp, User, Award } from 'lucide-react';
import { Link } from 'wouter';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useMetricLabels } from '@/hooks/use-metric-labels';
import { toCalendarDate } from '@/utils/date-utils';
import { formatMeasurement, formatRecorded } from '@shared/duration-format';

interface Measurement {
  id: string;
  athleteId: string;
  athleteName: string;
  metricType: string;
  metricName?: string;
  value: number;
  unit?: string;
  date: string;
  notes?: string;
  teamName?: string;
}

interface MeasurementsTimelineProps {
  measurements: Measurement[];
}

/**
 * Two-tier label resolution for a timeline entry:
 *   1. Server-supplied metricName (preferred — built against the payload)
 *   2. Org-aware live label from useMetricLabels — handles custom org
 *      metrics, per-org label overrides, AND the unknown-code fallback
 *      (underscore-split prose) internally, so no third tier is needed
 *      here.
 */
function resolveTimelineLabel(
  measurement: Measurement,
  getLabel: (code: string) => string,
): string {
  return measurement.metricName ?? getLabel(measurement.metricType);
}

export function MeasurementsTimeline({ measurements }: MeasurementsTimelineProps) {
  const { getLabel, formats } = useMetricLabels();
  const formatDate = (dateStr: string) => {
    const date = toCalendarDate(dateStr);
    if (!date) return '';
    const now = new Date();
    const diffTime = Math.abs(now.getTime() - date.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };

  const formatValue = (value: number, metricType: string) => {
    // Format based on metric type
    // Add null check to prevent crashes when value or metricType is undefined
    if (value === undefined || value === null || typeof value !== 'number') {
      return 'N/A';
    }
    if (!metricType) {
      return formatRecorded(value);
    }
    if (formats[metricType]) {
      return formatMeasurement(value, formats[metricType]);
    }
    if (metricType.includes('TIME') || metricType.includes('DASH')) {
      return `${formatRecorded(value)}s`;
    }
    if (metricType.includes('JUMP') || metricType.includes('HEIGHT')) {
      return `${formatRecorded(value, 1)}"`;
    }
    return formatRecorded(value);
  };

  const getMetricIcon = (metricType: string) => {
    // Add null check to prevent crashes when metricType is undefined
    if (!metricType) return Award;
    if (metricType.includes('JUMP')) return TrendingUp;
    if (metricType.includes('DASH') || metricType.includes('TIME')) return Award;
    return Award;
  };

  const getMetricColor = (metricType: string) => {
    // Add null check to prevent crashes when metricType is undefined
    if (!metricType) return 'bg-gray-100 text-gray-800';

    const colors: Record<string, string> = {
      'FLY10_TIME': 'bg-blue-100 text-blue-800',
      'VERTICAL_JUMP': 'bg-green-100 text-green-800',
      'AGILITY_505_M': 'bg-purple-100 text-purple-800',
      'AGILITY_505_YD': 'bg-purple-100 text-purple-800',
      'AGILITY_5105': 'bg-purple-100 text-purple-800',
      'T_TEST': 'bg-orange-100 text-orange-800',
      'DASH_40YD': 'bg-red-100 text-red-800',
      'RSI': 'bg-yellow-100 text-yellow-800',
    };
    return colors[metricType] || 'bg-gray-100 text-gray-800';
  };

  if (measurements.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <Calendar className="h-12 w-12 text-muted-foreground mb-4" />
        <h3 className="text-lg font-semibold">No recent measurements</h3>
        <p className="text-sm text-muted-foreground mt-2">
          Add measurements to track athlete performance
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="measurements-timeline"
      className="space-y-4 p-4"
    >
      {measurements.map((measurement, index) => {
        const Icon = getMetricIcon(measurement.metricType);
        const metricColor = getMetricColor(measurement.metricType);
        const formattedDate = formatDate(measurement.date);
        const formattedValue = formatValue(measurement.value, measurement.metricType);

        return (
          <Card
            key={measurement.id}
            data-testid="measurement-item"
            className="hover:shadow-md transition-shadow"
          >
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 max-w-full">
                  <CardTitle className="text-base flex items-center gap-2">
                    <User className="h-4 w-4 text-muted-foreground shrink-0" />
                    <Link href={`/athletes/${measurement.athleteId}`} className="min-w-0">
                      <span
                        data-testid="measurement-athlete"
                        className="block text-primary hover:underline cursor-pointer truncate"
                      >
                        {measurement.athleteName}
                      </span>
                    </Link>
                  </CardTitle>
                  {measurement.teamName && (
                    <CardDescription className="mt-1 truncate">
                      {measurement.teamName}
                    </CardDescription>
                  )}
                </div>
                <Badge
                  data-testid="measurement-metric"
                  className={`${metricColor} shrink-0`}
                  variant="secondary"
                >
                  <Icon className="h-3 w-3 mr-1" />
                  {resolveTimelineLabel(measurement, getLabel)}
                </Badge>
              </div>
            </CardHeader>

            <CardContent className="space-y-3">
              {/* Value */}
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Result:</span>
                <span
                  data-testid="measurement-value"
                  className="text-2xl font-bold text-foreground"
                >
                  {formattedValue}
                </span>
              </div>

              {/* Date */}
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Calendar className="h-4 w-4" />
                <span>{formattedDate}</span>
              </div>

              {/* Notes */}
              {measurement.notes && (
                <div className="pt-2 border-t">
                  <p className="text-sm text-muted-foreground italic">
                    "{measurement.notes}"
                  </p>
                </div>
              )}

              {/* Divider for timeline effect */}
              {index < measurements.length - 1 && (
                <div className="border-b border-dashed pt-2" />
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
