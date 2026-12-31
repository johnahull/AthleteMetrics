/**
 * The drill-down behind a metric card's graph: dated chart, one test day in detail, and every attempt.
 * Read-only, and it shows only the rows the page already loaded for the card.
 */
import { useMemo, useState } from 'react';
import { Line } from 'react-chartjs-2';
import type { ChartOptions } from 'chart.js';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import '@/lib/chart-setup';
import { ResponsiveDialog, ResponsiveDialogContent } from '@/components/ui/responsive-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { useMetricLabels } from '@/hooks/use-metric-labels';
import { useAvailableMetrics } from '@/hooks/use-available-metrics';
import { MetricDirectionLabel } from './AthleteMetricExplanation';
import { formatMeasurement } from '@shared/duration-format';
import { formatFlyInDistance } from '@shared/fly-run-in';
import { formatMetricValue } from '@/lib/metrics';
import { isLowerBetter } from '@/constants/metrics';
import { HOP_SET_LABELS } from '@shared/hop-set';
import { dayOf, filterBestPerDate, GROWTH_NOTE, SNAPSHOT_NOTE } from '@/utils/athlete-dashboard-utils';
import { toCalendarDate } from '@/utils/date-utils';
import {
  athleteNote, changeLine, chartRange, fullDay, hopPartners, isCalculatedRow, otherMetricsThatDay, sortAttempts,
  type HistoryRow,
} from '@/utils/metric-history';

const OTHERS_SHOWN = 6;
/** The default page size of GET /api/measurements (PAGINATION.DEFAULT_LIMIT): at it, older rows may be missing */
const ROW_LIMIT = 1000;

interface MetricHistoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  metric: string;
  displayName: string;
  units: string;
  metricType?: 'lower_is_better' | 'higher_is_better' | 'tracking';
  /** This metric's rows */
  measurements: HistoryRow[];
  /** Every metric's rows, for "Also tested this day" */
  allMeasurements?: HistoryRow[];
  /** The card's own current value and PR */
  currentValue: number | null;
  prValue: number | null;
  /** The day the card dates the PR, when it has one */
  prDate?: string;
  /** Athlete under 14 or with no birth date */
  showGrowthNote?: boolean;
}

export function MetricHistoryDialog({
  open, onOpenChange, metric, displayName, units: configuredUnits, metricType, measurements, allMeasurements = [],
  currentValue, prValue, prDate, showGrowthNote = false,
}: MetricHistoryDialogProps) {
  const { getLabel, getUnit, formats, types } = useMetricLabels();
  const { metrics } = useAvailableMetrics();
  const isMobile = useIsMobile();
  const isTracking = metricType === 'tracking';
  const lowerIsBetter = isLowerBetter(metric, metricType);
  // A metric the organization has not configured has no unit; its rows do (and "faster" depends on it)
  const units = configuredUnits || measurements.find((r) => r.units)?.units || '';

  const text = (value: number, code = metric, unit = units) => formatMetricValue(value, unit, formats[code]);

  // ["height 15.4 in", "contact 0.220 s"] for a result entered as a 10/5 set
  const partnerTexts = (row: HistoryRow) => hopPartners(row, allMeasurements)
    .map((p) => `${HOP_SET_LABELS[p.metric!]} ${text(Number(p.value), p.metric, p.units ?? getUnit(p.metric!))}`);

  // One point per test day, oldest first
  const days = useMemo(
    () => filterBestPerDate(measurements, lowerIsBetter)
      .map((r) => ({ date: dayOf(r.date), value: Number(r.value) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    [measurements, lowerIsBetter],
  );
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [showAllOthers, setShowAllOthers] = useState(false);
  const found = days.findIndex((d) => d.date === selectedDate);
  const index = found >= 0 ? found : days.length - 1;
  const selected = days[index];
  const previous = days[index - 1];
  // A tied PR is dated like the card: its record's date, else the newest day with that value
  const prMatches = isTracking || prValue == null ? [] : days.filter((d) => d.value === prValue);
  const prDay = prMatches.find((d) => prDate && d.date === dayOf(prDate)) ?? prMatches[prMatches.length - 1];
  const select = (i: number) => {
    setSelectedDate(days[i]?.date ?? null);
    setShowAllOthers(false);
  };

  const attempts = useMemo(
    () => sortAttempts(measurements.filter((r) => dayOf(r.date) === selected?.date)),
    [measurements, selected?.date],
  );
  const counted = attempts.filter((r) => !isCalculatedRow(r));
  // The day's value can come from a calculated row: then no timed attempt is "the best of" the day
  const countedBest = counted.length > 1
    ? filterBestPerDate(counted, lowerIsBetter)[0]
    : undefined;
  const notes = Array.from(new Set(attempts.map((r) => athleteNote(r.notes)).filter(Boolean)));
  const event = attempts.find((r) => r.eventNameSnapshot)?.eventNameSnapshot;
  const others = useMemo(
    () => otherMetricsThatDay(
      allMeasurements, metric, selected?.date ?? '', types,
      Object.fromEntries(metrics.map((m) => [m.code, m.category])),
    ),
    [allMeasurements, metric, selected?.date, types, metrics],
  );

  const change = !isTracking && selected && previous
    ? changeLine({
        value: selected.value, previous: previous.value, previousDate: previous.date,
        metric, metricType, units, durationFormat: formats[metric],
      })
    : null;

  // All attempts, newest day first, run order inside a day; the PR star goes on one row only
  const tableRows = useMemo(
    () => [...days].reverse().flatMap((d) => sortAttempts(measurements.filter((r) => dayOf(r.date) === d.date))),
    [days, measurements],
  );
  const prRow = prDay && tableRows.find((r) => dayOf(r.date) === prDay.date && Number(r.value) === prDay.value);
  const showOrganization = new Set(measurements.map((r) => r.organizationName).filter(Boolean)).size > 1;

  const range = days.length ? chartRange(days.map((d) => d.value), metric, units) : undefined;
  const chartData = {
    datasets: [{
      data: days.map((d) => ({ x: toCalendarDate(d.date)!.getTime(), y: d.value })),
      borderColor: '#3b82f6',
      borderWidth: 2,
      pointBackgroundColor: days.map((d) => (d === prDay ? '#eab308' : '#3b82f6')),
      pointBorderColor: days.map((_, i) => (i === index ? '#1e3a8a' : '#ffffff')),
      pointBorderWidth: days.map((_, i) => (i === index ? 3 : 1)),
      pointRadius: days.map((d, i) => (i === index ? 8 : d === prDay ? 7 : 4)),
    }],
  };
  const chartOptions: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    // Nearest day by horizontal position: a point is too small to hit on a phone
    interaction: { mode: 'nearest', axis: 'x', intersect: false },
    onClick: (_event, elements) => {
      if (elements[0]) select(elements[0].index);
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: (items) => (items[0] ? fullDay(days[items[0].dataIndex].date) : ''),
          label: (item) => text(item.parsed.y ?? 0),
        },
      },
    },
    scales: {
      x: { type: 'time', time: { minUnit: 'day', tooltipFormat: 'MMM d, yyyy', displayFormats: { day: 'MMM d', week: 'MMM d', month: 'MMM yy' } }, ticks: { maxTicksLimit: isMobile ? 4 : 8 } },
      y: {
        ...range,
        // The range is not on round numbers: labelling its ends would crowd the next tick
        ticks: { includeBounds: false, callback: (v) => (formats[metric] ? formatMeasurement(Number(v), formats[metric]) : Number(v).toFixed(2)) },
      },
    },
  };

  const summary = [
    currentValue != null ? `Current ${text(currentValue)}` : null,
    prDay ? `Personal record (PR) ${text(prDay.value)} (${fullDay(prDay.date)})` : null,
  ].filter(Boolean).join(' · ');

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-3xl" title={`${displayName} history`} description="Best result each test day">
        <div data-vaul-no-drag className="max-h-[min(68vh,calc(100dvh-12rem))] space-y-4 overflow-y-auto">
          <div>
            <p data-testid="history-summary" className="text-sm text-gray-700">{summary}</p>
            <MetricDirectionLabel metricType={metricType} />
            {allMeasurements.length >= ROW_LIMIT && (
              <p className="text-xs text-amber-700">Some older results may not be shown</p>
            )}
          </div>

          <div className="h-56 sm:h-72" role="img" aria-label={`${displayName}: ${days.length} test days. Use the previous and next buttons to read each one.`}>
            <Line data={chartData} options={chartOptions} />
          </div>

          {/* Always mounted, so a change of day is announced */}
          <p role="status" className="sr-only">
            {selected && [fullDay(selected.date), text(selected.value), change?.text].filter(Boolean).join('. ')}
          </p>

          {selected && (
            <section data-testid="history-day" className="rounded-md border border-blue-200 bg-blue-50/40 p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <Button variant="outline" size="icon" className="h-11 w-11 shrink-0 aria-disabled:opacity-50" aria-disabled={index === 0} onClick={() => { if (!(index === 0)) select(index - 1); }} aria-label="Previous test day">
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </Button>
                <div className="text-center">
                  <h3 className="font-semibold">{fullDay(selected.date)}</h3>
                  {event && <p className="text-gray-600">{event}</p>}
                </div>
                <Button variant="outline" size="icon" className="h-11 w-11 shrink-0 aria-disabled:opacity-50" aria-disabled={index === days.length - 1} onClick={() => { if (!(index === days.length - 1)) select(index + 1); }} aria-label="Next test day">
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>

              {change && <p className="mt-2 font-medium text-gray-900">{change.text}</p>}
              {change?.lower && (
                <p className="text-xs text-gray-600">{SNAPSHOT_NOTE}{showGrowthNote ? ` ${GROWTH_NOTE}` : ''}</p>
              )}

              <ul className="mt-2 flex flex-wrap gap-2" aria-label="Attempts">
                {attempts.map((r, i) => {
                  const inputs = r.calculationMetadata?.sourceValues;
                  const runIn = metric.startsWith('FLY') ? formatFlyInDistance(metric, r.flyInDistance) : '-';
                  const best = !isTracking && counted.length > 1 && !isCalculatedRow(r) && Number(r.value) === selected.value;
                  return (
                    <li key={r.id ?? i} className={`rounded-md border px-2 py-1 ${best ? 'border-yellow-600 bg-yellow-50 font-semibold' : 'bg-white'}`}>
                      {text(Number(r.value), metric, r.units ?? units)}
                      {typeof inputs?.load === 'number' && typeof inputs.reps === 'number' && ` · ${inputs.reps} reps @ ${inputs.load}`}
                      {runIn !== '-' && ` · ${runIn} run-in`}
                      {partnerTexts(r).map((t) => ` · ${t}`).join('')}
                      {isCalculatedRow(r) && ' · Calculated'}
                    </li>
                  );
                })}
              </ul>
              {!isTracking && countedBest && (
                <p className="mt-1 text-xs text-gray-600">
                  {Number(countedBest.value) === selected.value
                    ? `Best of ${counted.length}`
                    : `Best timed attempt ${text(Number(countedBest.value), metric, countedBest.units ?? units)}`}
                </p>
              )}
              {notes.map((n) => <p key={n} className="mt-1">Note: {n}</p>)}

              {others.length > 0 && (
                <div className="mt-3">
                  <p className="font-medium">Also tested this day</p>
                  <ul className="mt-1 flex flex-wrap gap-2">
                    {(showAllOthers ? others : others.slice(0, OTHERS_SHOWN)).map((o) => (
                      <li key={o.metric} className="rounded-md border bg-white px-2 py-1">
                        {getLabel(o.metric!)} {text(Number(o.value), o.metric, o.units ?? getUnit(o.metric!))}
                      </li>
                    ))}
                  </ul>
                  {!showAllOthers && others.length > OTHERS_SHOWN && (
                    <Button variant="link" size="sm" className="px-0" onClick={() => setShowAllOthers(true)}>
                      Show all {others.length}
                    </Button>
                  )}
                </div>
              )}
            </section>
          )}

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Result</TableHead>
                <TableHead>Event</TableHead>
                {showOrganization && <TableHead>Organization</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {tableRows.map((r, i) => (
                <TableRow key={r.id ?? i} className={dayOf(r.date) === selected?.date ? 'bg-blue-50' : undefined} aria-current={dayOf(r.date) === selected?.date ? 'date' : undefined}>
                  <TableCell>{fullDay(r.date)}</TableCell>
                  <TableCell>
                    {text(Number(r.value), metric, r.units ?? units)}
                    {r === prRow && <span role="img" aria-label="Personal record" className="ml-1 text-yellow-700">★</span>}
                    {isCalculatedRow(r) && <span className="ml-1 text-xs text-gray-500">Calculated</span>}
                    {partnerTexts(r).length > 0 && <span className="block text-xs text-gray-500">{partnerTexts(r).join(' · ')}</span>}
                  </TableCell>
                  <TableCell>{r.eventNameSnapshot ?? '—'}</TableCell>
                  {showOrganization && <TableCell>{r.organizationName ?? '—'}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {isMobile && (
          <Button variant="outline" className="mt-3 w-full" onClick={() => onOpenChange(false)}>Close</Button>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
