import { Fragment, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { useCollapsedCard } from '@/hooks/useCollapsedCard';
import { formatCalendarDate } from '@/utils/date-utils';
import { placeReviews, reviewTarget, type RunReviews } from '@/utils/run-reviews';
import { RunReviewActions } from './RunReviewActions';
import { BestMark } from './BestMark';
import { bestTopMph, dashTopMph, formatMph } from '@/utils/fly-runs';
import {
  bestGateKeys,
  bestIntervalKeys,
  bestMphCellKeys,
  describeInterval,
  filterRunsByRange,
  groupSprintRuns,
  localDateString,
  summarizeSprintRuns,
  summarizeWindowChange,
  type SprintRange,
  type SprintRun,
  type SprintRunMeasurement,
  type SprintUnit,
} from '@/utils/sprint-runs';
import type { RunDetail } from '@shared/report-charts';
import { formatRecorded } from '@shared/duration-format';

interface SprintRunsCardProps {
  measurements: SprintRunMeasurement[];
  className?: string;
  /**
   * Report section: the rows given are the whole window, so there is no range, unit or expand control. Both units are
   * shown one after the other, and the summary and each block of table rows carry data-report-chart so the PDF
   * capture takes them as separate images (a block per 12 runs keeps every image shorter than a page).
   */
  reportMode?: boolean;
  /**
   * Best fly 10 cards computed from dash splits. Off by default: the Flying runs card shows fly bests. Reports pass it
   * for payloads from before fly drill rows were included, which have no Flying runs card.
   */
  showBestFlies?: boolean;
  /** Report mode only: 'summary' is the tiles, the best Top mph and the change over the window; 'full' adds the run tables */
  detail?: RunDetail;
  /** Report mode only: the payload hit its row cap, so runs before this date are missing */
  cappedFrom?: string;
  /** Form review video links on the run rows and, for a coach (onAdd), the add button. Ignored in report mode. */
  runReviews?: RunReviews;
}

const UNIT_SUFFIX: Record<SprintUnit, string> = { YD: 'yd', M: 'm' };

const UNIT_NAME: Record<SprintUnit, string> = { YD: 'Yards', M: 'Meters' };

const REPORT_TABLE_CHUNK = 12;
// The PDF capture takes at most 60 images per report: this keeps a unit to 1 summary + 4 table images
const REPORT_MAX_RUNS = 48;

const RANGE_LABEL: Record<SprintRange, string> = { '6m': 'Last 6 months', '12m': 'Last 12 months', all: 'All time' };

const intervalKey = (from: number, to: number) => `${from}-${to}`;

const minus = (seconds: number) => `−${formatRecorded(Math.abs(seconds))} s`;

function SummaryStat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div role="group" aria-label={label} className="rounded-lg border bg-gray-50 p-3">
      <div className="text-sm text-gray-600">{label}</div>
      <div className="text-2xl font-bold text-gray-900 tabular-nums">{value}</div>
      {note && <div className="text-sm text-gray-600">{note}</div>}
    </div>
  );
}

const finalTime = (run: SprintRun) => run.gates.find(g => g.distance === run.finalDistance)?.time;

/** Runs that hold the fastest Final Time for their distance, when that distance has two or more runs */
function personalBestKeys(runs: SprintRun[]): Set<string> {
  const byDistance = new Map<number, SprintRun[]>();
  for (const run of runs) {
    if (!run.hasFinal) continue;
    byDistance.set(run.finalDistance, [...(byDistance.get(run.finalDistance) ?? []), run]);
  }
  const keys = new Set<string>();
  for (const group of byDistance.values()) {
    if (group.length < 2) continue;
    // Runs are newest first: on a tie the older run (later in the array) keeps the PR
    const best = group.reduce((a, b) => ((finalTime(b) ?? Infinity) <= (finalTime(a) ?? Infinity) ? b : a));
    keys.add(best.key);
  }
  return keys;
}

interface SprintUnitBodyProps {
  unit: SprintUnit;
  /** Every run of this unit: PR and the faster marker compare against these */
  allRuns: SprintRun[];
  /** The runs shown */
  runs: SprintRun[];
  expanded: Set<string>;
  onToggle: (key: string) => void;
  reportMode?: boolean;
  /** Report mode with both units: name the unit above its summary */
  showUnitName?: boolean;
  showBestFlies?: boolean;
  detail?: RunDetail;
  cappedFrom?: string;
  runReviews?: RunReviews;
}

function SprintUnitBody({ unit, allRuns, runs, expanded, onToggle, reportMode = false, showUnitName = false, showBestFlies = false, detail = 'full', cappedFrom, runReviews }: SprintUnitBodyProps) {
  const suffix = UNIT_SUFFIX[unit];
  const unitName = UNIT_NAME[unit];

  const { distances, intervals } = useMemo(() => {
    const dist = new Set<number>();
    const ivs = new Map<string, { from: number; to: number; runInYd?: number }>();
    for (const run of runs) {
      run.gates.forEach(g => dist.add(g.distance));
      run.intervals.forEach(i => ivs.set(intervalKey(i.from, i.to), { from: i.from, to: i.to, runInYd: i.runInYd }));
    }
    return {
      distances: [...dist].sort((a, b) => a - b),
      intervals: [...ivs.values()].sort((a, b) => a.from - b.from || a.to - b.to),
    };
  }, [runs]);

  const prKeys = useMemo(() => personalBestKeys(allRuns), [allRuns]);
  // All runs, not the shown range; a report never stars
  const bestKeys = useMemo(() => (reportMode ? new Set<string>() : new Set([
    ...bestGateKeys(allRuns),
    ...bestIntervalKeys(allRuns),
    ...bestMphCellKeys(allRuns.map(r => ({ key: `${r.key}|mph`, mph: dashTopMph(r.intervals, r.unit) }))),
  ])), [reportMode, allRuns]);
  const summary = useMemo(() => summarizeSprintRuns(runs), [runs]);
  const summaryLevel = reportMode && detail === 'summary';
  const topMph = useMemo(() => (summaryLevel ? bestTopMph(runs) : null), [summaryLevel, runs]);
  // A capped payload starts after the window does, so its first session is not the window's
  // cappedFrom stands for 'capped': the service sets ...From only when capped (the ...Capped boolean is informational)
  const change = useMemo(() => (summaryLevel && !cappedFrom ? summarizeWindowChange(runs) : null), [summaryLevel, cappedFrom, runs]);
  const indexByKey = useMemo(() => new Map(allRuns.map((r, i) => [r.key, i])), [allRuns]);
  const placedReviews = useMemo(() => (runReviews && !reportMode ? placeReviews(runs, runReviews.reviews, runReviews.knownRunIds) : null), [runs, runReviews, reportMode]);

  // Seconds faster than the same interval in the next-older run (an earlier date) that has it, at the stored 3 dp
  const fasterBy = (run: SprintRun, from: number, to: number): number | null => {
    const index = indexByKey.get(run.key) ?? -1;
    const current = run.intervals.find(i => i.from === from && i.to === to);
    if (!current) return null;
    for (let j = index + 1; j < allRuns.length; j++) {
      if (allRuns[j].date >= run.date) continue;
      const older = allRuns[j].intervals.find(i => i.from === from && i.to === to);
      if (older) {
        const gain = Math.round((older.time - current.time) * 1000) / 1000;
        return gain > 0 ? gain : null;
      }
    }
    return null;
  };

  const summaryStats = (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
      {summary.bestFinal && (
        <SummaryStat
          label={`Best ${summary.bestFinal.distance} ${suffix}`}
          value={`${formatRecorded(summary.bestFinal.time)} s`}
          // With the change line shown, a second since-first-run number beside it would confuse
          note={summary.bestFinal.delta !== null && !change ? `${minus(summary.bestFinal.delta)} since ${formatCalendarDate(summary.bestFinal.sinceDate)}` : undefined}
        />
      )}
      {showBestFlies && summary.bestFlies.map(fly => (
        <SummaryStat
          key={fly.runInYd}
          label={`Best fly 10 (RI${fly.runInYd})`}
          value={`${formatRecorded(fly.time)} s`}
          note={fly.delta !== null ? `${minus(fly.delta)} since ${formatCalendarDate(fly.sinceDate)}` : undefined}
        />
      ))}
      {topMph && (
        <SummaryStat label={`Best Top 10 ${suffix} mph`} value={`${formatMph(topMph.mph)} mph`} note={formatCalendarDate(topMph.date)} />
      )}
      {summary.biggestGain && (
        <SummaryStat
          label="Biggest gain"
          value={`${summary.biggestGain.from}–${summary.biggestGain.to} ${suffix}`}
          note={minus(summary.biggestGain.gain)}
        />
      )}
      <SummaryStat
        label="Runs recorded"
        value={String(summary.runCount)}
        note={
          summary.firstDate && summary.lastDate && summary.firstDate !== summary.lastDate
            ? `${formatCalendarDate(summary.firstDate)} – ${formatCalendarDate(summary.lastDate)}`
            : summary.firstDate
              ? formatCalendarDate(summary.firstDate)
              : undefined
        }
      />
    </div>
  );

  const shownRuns = reportMode ? runs.slice(0, REPORT_MAX_RUNS) : runs;
  // The faster marker needs a previous run to compare against
  const fasterNote = shownRuns.length < 2
    ? ''
    : reportMode
      ? ' Green with a ▼ means faster than the same interval in the previous run of this report.'
      : ' Green with a ▼ means faster than the same interval in the previous run.';
  const bestNote = bestKeys.size > 0 ? ' ★ marks the all-time best in each column.' : '';
  const hint = (
    <p className="text-sm text-gray-600 mb-3">
      {`Cumulative gate times, then the time between gates.${fasterNote}${bestNote}`}
      {reportMode && ' PR is the best final time in this report’s period.'}
      {shownRuns.length < runs.length && ` Showing the newest ${shownRuns.length} of ${runs.length} runs.`}
    </p>
  );

  const renderTable = (rows: SprintRun[], label?: string) => (
    <Table {...(label ? { 'aria-label': label } : { 'aria-labelledby': 'sprint-runs-heading' })}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Date</TableHead>
          {distances.map(d => (
            <TableHead key={`g${d}`} scope="col" className="text-right">{`${d} ${suffix}`}</TableHead>
          ))}
          {intervals.map(i => (
            <TableHead key={`i${i.from}-${i.to}`} scope="col" className="text-right">
              {`${i.from}–${i.to} ${suffix}`}
              {i.runInYd !== undefined && (
                <abbr title={`${i.runInYd} yd run-in`} className="font-normal no-underline">{` (RI${i.runInYd})`}</abbr>
              )}
            </TableHead>
          ))}
          {/* An average over a 10 yd (or m) segment, not peak speed */}
          <TableHead scope="col" className="text-right">{`Top 10 ${suffix} mph`}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((run) => {
          const open = !reportMode && expanded.has(run.key);
          const bestMph = bestKeys.has(`${run.key}|mph`);
          const detailId = `sprint-run-detail-${run.key}`;
          return (
          <Fragment key={run.key}>
          <TableRow>
            <TableHead scope="row" className="whitespace-nowrap font-normal text-foreground">
              {reportMode ? (
                formatCalendarDate(run.date)
              ) : (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? detailId : undefined}
                  onClick={() => onToggle(run.key)}
                  className="rounded px-1 -mx-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {formatCalendarDate(run.date)}
                </button>
              )}
              {prKeys.has(run.key) && <Badge className="ml-2 bg-green-700 text-white">PR</Badge>}
              {placedReviews && (
                <RunReviewActions
                  reviews={placedReviews.get(run.key) ?? []}
                  date={run.date}
                  onAdd={runReviews?.onAdd && (() => runReviews.onAdd!(reviewTarget(run.date, run.runId, run.organizationId)))}
                />
              )}
              {run.pooled && <div className="text-xs text-gray-600">mixed attempts</div>}
            </TableHead>
            {distances.map(d => {
              const gate = run.gates.find(g => g.distance === d);
              const isBest = bestKeys.has(`${run.key}|${d}`);
              return (
                <TableCell
                  key={`g${d}`}
                  className={cn('text-right tabular-nums', isBest && 'font-bold whitespace-nowrap')}
                  data-best={isBest ? 'true' : undefined}
                  title={isBest ? 'All-time best' : undefined}
                >
                  {gate ? formatRecorded(gate.time) : '—'}
                  {isBest && <BestMark />}
                </TableCell>
              );
            })}
            {intervals.map(i => {
              const cell = run.intervals.find(x => x.from === i.from && x.to === i.to);
              const gain = cell ? fasterBy(run, i.from, i.to) : null;
              const isBest = bestKeys.has(`${run.key}|${i.from}-${i.to}`);
              return (
                <TableCell
                  key={`i${i.from}-${i.to}`}
                  className={cn('text-right tabular-nums', gain !== null && 'text-green-700 font-medium', isBest && 'font-bold whitespace-nowrap')}
                  data-faster={gain !== null ? 'true' : undefined}
                  data-best={isBest ? 'true' : undefined}
                  title={isBest ? 'All-time best' : undefined}
                >
                  {cell ? formatRecorded(cell.time) : '—'}
                  {isBest && <BestMark />}
                  {gain !== null && <span aria-hidden="true" className="ml-1 text-xs">▼</span>}
                  {gain !== null && <span className="sr-only">{`, ${formatRecorded(gain)} seconds faster than previous run`}</span>}
                </TableCell>
              );
            })}
            <TableCell
              className={cn('text-right tabular-nums font-medium', bestMph && 'font-bold whitespace-nowrap')}
              data-column="top-mph"
              data-best={bestMph ? 'true' : undefined}
              title={bestMph ? 'All-time best' : undefined}
            >
              {formatMph(dashTopMph(run.intervals, run.unit))}
              {bestMph && <BestMark />}
            </TableCell>
          </TableRow>
          {open && (
            <TableRow id={detailId}>
              <TableCell colSpan={2 + distances.length + intervals.length} className="bg-gray-50">
                <div className="flex flex-col gap-1 text-sm text-gray-800">
                  <div>
                    {`Gates: ${run.gates.map(g => `${g.distance} ${suffix} ${g.time.toFixed(3)} s`).join(' · ')}`}
                  </div>
                  {run.intervals.map(i => (
                    <div key={`${i.from}-${i.to}`} className="tabular-nums">{describeInterval(run, i)}</div>
                  ))}
                  {run.pooled && <div>Mixed attempts: fastest time per distance across the day</div>}
                  {!run.pooled && !run.hasFinal && <div>Partial run: no final time recorded</div>}
                </div>
              </TableCell>
            </TableRow>
          )}
          </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );

  if (!reportMode) {
    return (
      <>
        {summaryStats}
        {hint}
        {renderTable(runs)}
      </>
    );
  }

  const cappedNote = cappedFrom ? (
    <p className="text-sm text-gray-600">{`From ${formatCalendarDate(cappedFrom)}: older runs are not included (that day may be incomplete).`}</p>
  ) : null;

  if (summaryLevel) {
    const recentSessions = change && change.recent.fromDate !== change.recent.toDate;
    return (
      <div className="space-y-3">
        {showUnitName && <h3 className="text-lg font-medium text-gray-900">{unitName}</h3>}
        <div data-report-chart={`sprintRuns:${unit}:summary`} data-report-chart-title={`Sprint runs — ${unitName}`} className="bg-white">
          {summaryStats}
          {change && (
            <p className="text-sm text-gray-800 mb-2">
              {`Change at ${change.distance} ${suffix}: `}
              {change.withinNoise
                // Two decimals: the 2% rule uses the unrounded value, so 1.98% must not print as 2.0%
                ? `within normal variation (${Math.abs(change.pct).toFixed(2)}%). `
                : `${formatRecorded(Math.abs(change.change))} s ${change.change < 0 ? 'faster' : 'slower'} (${Math.abs(change.pct).toFixed(1)}%). `}
              {`Best of the first session ${formatRecorded(change.first.time)} s (${formatCalendarDate(change.first.date)}); `}
              {recentSessions
                ? `best of the last 2 sessions ${formatRecorded(change.recent.time)} s (${formatCalendarDate(change.recent.fromDate)} – ${formatCalendarDate(change.recent.toDate)}).`
                : `best of the last session ${formatRecorded(change.recent.time)} s (${formatCalendarDate(change.recent.toDate)}).`}
            </p>
          )}
          {cappedNote}
        </div>
      </div>
    );
  }

  const chunks: SprintRun[][] = [];
  for (let i = 0; i < shownRuns.length; i += REPORT_TABLE_CHUNK) chunks.push(shownRuns.slice(i, i + REPORT_TABLE_CHUNK));
  const title = `Sprint runs — ${unitName}`;

  return (
    <div className="space-y-3">
      {showUnitName && <h3 className="text-lg font-medium text-gray-900">{unitName}</h3>}
      <div data-report-chart={`sprintRuns:${unit}:summary`} data-report-chart-title={title} className="bg-white">
        {summaryStats}
        {hint}
        {cappedNote}
      </div>
      {/* The screen scrolls sideways on a narrow window; each block grows to its full width so the capture is not cut off */}
      <div className="overflow-x-auto">
        {chunks.map((rows, index) => (
          <div
            key={index}
            data-report-chart={`sprintRuns:${unit}:table:${index + 1}`}
            data-report-chart-title={chunks.length > 1 ? `${title} (${index + 1} of ${chunks.length})` : title}
            className="w-max min-w-full bg-white [&>div]:overflow-visible"
          >
            {renderTable(rows, chunks.length > 1 ? `${title} (${index + 1} of ${chunks.length})` : title)}
          </div>
        ))}
      </div>
    </div>
  );
}

export function SprintRunsCard({ measurements, className, reportMode = false, showBestFlies = false, detail = 'full', cappedFrom, runReviews }: SprintRunsCardProps) {
  const runsByUnit = useMemo(
    () => ({ YD: groupSprintRuns(measurements, 'YD'), M: groupSprintRuns(measurements, 'M') }),
    [measurements],
  );
  const [picked, setPicked] = useState<SprintUnit | null>(null);
  const [range, setRange] = useState<SprintRange>('12m');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const hasBoth = runsByUnit.YD.length > 0 && runsByUnit.M.length > 0;
  const newestM = runsByUnit.M[0]?.date;
  const newestYd = runsByUnit.YD[0]?.date;
  const defaultUnit: SprintUnit = newestM !== undefined && (newestYd === undefined || newestM > newestYd) ? 'M' : 'YD';
  const unit: SprintUnit = picked && runsByUnit[picked].length > 0 ? picked : defaultUnit;
  // PR and the faster marker use every run; the range only limits what is shown
  const allRuns = runsByUnit[unit];
  const runs = useMemo(() => filterRunsByRange(allRuns, range, localDateString()), [allRuns, range]);
  // Live page only: a report always shows its content
  const [collapsed, setCollapsed] = useCollapsedCard('athletemetrics:card-collapsed:sprint-runs');
  const allSummary = useMemo(() => summarizeSprintRuns(allRuns), [allRuns]);

  if (runsByUnit.YD.length === 0 && runsByUnit.M.length === 0) return null;

  const toggleRun = (key: string) =>
    setExpanded(prev => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  if (reportMode) {
    return (
      <Card className={cn("bg-white", className)}>
        <CardHeader>
          <h2 id="sprint-runs-heading" className="text-xl font-semibold text-gray-900">Sprint runs</h2>
        </CardHeader>
        <CardContent className="space-y-8">
          {(['YD', 'M'] as const).filter(u => runsByUnit[u].length > 0).map(u => (
            <SprintUnitBody
              key={u}
              unit={u}
              allRuns={runsByUnit[u]}
              runs={runsByUnit[u]}
              expanded={expanded}
              onToggle={toggleRun}
              reportMode
              showUnitName={hasBoth}
              showBestFlies={showBestFlies}
              detail={detail}
              cappedFrom={cappedFrom}
            />
          ))}
        </CardContent>
      </Card>
    );
  }

  const runCountLabel = `${allSummary.runCount} ${allSummary.runCount === 1 ? 'run' : 'runs'}`;
  const collapsedSummary = allSummary.bestFinal
    ? `Best ${allSummary.bestFinal.distance} ${UNIT_SUFFIX[unit]} ${formatRecorded(allSummary.bestFinal.time)} s · ${runCountLabel} (all time)`
    : `${runCountLabel} (all time)`;

  return (
    <Collapsible open={!collapsed} onOpenChange={(open) => setCollapsed(!open)} asChild>
      <Card className={cn("bg-white", className)}>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 id="sprint-runs-heading" className="text-xl font-semibold text-gray-900">
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronDown className={cn('h-5 w-5 text-gray-600 transition-transform', collapsed && '-rotate-90')} aria-hidden />
                  Sprint runs
                </button>
              </CollapsibleTrigger>
            </h2>
            {collapsed && <p className="mt-1 text-sm text-gray-600 tabular-nums">{collapsedSummary}</p>}
          </div>
          {!collapsed && (
            <div className="flex flex-wrap items-center gap-2">
              {hasBoth && (
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={unit}
                  onValueChange={(v) => v && setPicked(v as SprintUnit)}
                  aria-label="Distance unit"
                >
                  <ToggleGroupItem value="YD">Yards</ToggleGroupItem>
                  <ToggleGroupItem value="M">Meters</ToggleGroupItem>
                </ToggleGroup>
              )}
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={range}
                onValueChange={(v) => v && setRange(v as SprintRange)}
                aria-label="Time range"
              >
                {(Object.keys(RANGE_LABEL) as SprintRange[]).map(r => (
                  <ToggleGroupItem key={r} value={r}>{RANGE_LABEL[r]}</ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}
        </CardHeader>
        <CollapsibleContent>
          <CardContent>
            {runs.length === 0 ? (
              <div className="flex flex-col items-start gap-2 py-2">
                <p className="text-gray-700">{`No runs in the ${RANGE_LABEL[range].toLowerCase()}`}</p>
                <Button variant="outline" size="sm" onClick={() => setRange('all')}>Show all time</Button>
              </div>
            ) : (
              <SprintUnitBody unit={unit} allRuns={allRuns} runs={runs} expanded={expanded} onToggle={toggleRun} showBestFlies={showBestFlies} runReviews={runReviews} />
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
