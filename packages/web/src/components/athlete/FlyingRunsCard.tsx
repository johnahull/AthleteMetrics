import { Fragment, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { useCollapsedCard } from '@/hooks/useCollapsedCard';
import { toCalendarDate } from '@/utils/date-utils';
import { localDateString, type SprintRange, type SprintUnit } from '@/utils/sprint-runs';
import {
  bestFlyColumnKeys,
  filterSessionsByRange,
  formatMph,
  groupFlyDrills,
  summarizeFlyDrills,
  type FlyLeg,
  type FlyRep,
  type FlyRunMeasurement,
  type FlySession,
  type FlySummary,
  type FlyTile,
} from '@/utils/fly-runs';
import { toFlyRunRows, type FlyRunSourceRow } from '@/utils/fly-run-rows';
import { placeReviews, reviewTarget, type PlaceableReview, type RunReviews } from '@/utils/run-reviews';
import { RunReviewActions } from './RunReviewActions';
import { BestMark } from './BestMark';

interface FlyingRunsCardProps {
  /** Live pages: the athlete's raw measurement rows; fly drills are picked out, unverified and derived ones dropped */
  measurements?: FlyRunSourceRow[];
  /** Reports: the payload's fly drill rows */
  flyRows?: FlyRunMeasurement[];
  className?: string;
  /**
   * Report section (family-facing): tiles only, both units one after the other, no history. Typed-in flies count. Each
   * unit's tiles carry data-report-chart so the PDF capture takes them as an image.
   */
  reportMode?: boolean;
  /** Report mode only: the payload hit its row cap, so runs before this date are missing */
  cappedFrom?: string;
  /** Form review video links on the rep rows and, for a coach (onAdd), the add button. Ignored in report mode. */
  runReviews?: RunReviews;
}

const UNIT_NAME: Record<SprintUnit, string> = { YD: 'Yards', M: 'Meters' };

const RANGE_LABEL: Record<SprintRange, string> = { '6m': 'Last 6 months', '12m': 'Last 12 months', all: 'All time' };

const SEGMENTS = ['10-20', '20-30', '30-40'] as const;

const SOURCE_LABEL: Record<FlyRunMeasurement['source'], string | null> = { device: null, photo: 'Photo', manual: 'Manual entry' };

// Fly cells: green-100 behind gray-900 text is well above 4.5:1
const FLY_TINT = 'bg-green-100 text-gray-900';

const formatDate = (date: string) =>
  toCalendarDate(date)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) ?? date;

/** A trend that rounds to 0.0 mph reads as no change; the dash is spoken in words */
function Trend({ mph }: { mph: number | null }) {
  if (mph === null || Math.abs(mph) < 0.05) {
    return (
      <>
        <span aria-hidden="true">–</span>
        <span className="sr-only">{mph === null ? 'No trend yet' : 'No change'}</span>
      </>
    );
  }
  return <>{`${mph < 0 ? '−' : '+'}${Math.abs(mph).toFixed(1)} mph`}</>;
}

const reps = (n: number) => `${n} ${n === 1 ? 'rep' : 'reps'}`;

function flyLabel(rep: FlyRep): string {
  // A Flying 20: its drill (Final) time; legs whose drill row was cut show the label alone
  if (rep.kind === 'fly20') return rep.drill ? `20 yd fly · ${rep.drill.time.toFixed(2)} s` : '20 yd fly';
  const leg = rep.legs[0];
  // A 10 m fly has no run-in
  return leg.runInYd === null ? `10 m fly · ${leg.time.toFixed(2)} s` : `10 yd fly · from ${leg.runInYd}`;
}

const TILE_LABEL = (t: FlyTile) => (t.kind === 'fly20' ? '20 yd fly' : t.kind === 'fly10m' ? '10 m fly' : `${t.runInYd} yd run-in`);

function FlyTiles({ summary }: { summary: FlySummary }) {
  // Two per row on a phone; wider screens fit as many 9.5rem tiles as the card allows, so "20.7 mph" never spills
  return (
    <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">
      {summary.tiles.map(t => {
        const label = TILE_LABEL(t);
        return (
          <div key={label} role="group" aria-label={label} className="rounded-lg border bg-gray-50 p-3">
            <div className="text-sm font-medium text-gray-600">{label}</div>
            <div className="text-2xl font-bold text-gray-900 tabular-nums whitespace-nowrap">{`${formatMph(t.bestMph)} mph`}</div>
            <div className="text-sm text-gray-700 tabular-nums">{`${t.bestTime.toFixed(2)} s`}</div>
            <div className={cn('text-sm font-medium tabular-nums', t.trendMph !== null && t.trendMph >= 0.05 ? 'text-green-700' : 'text-gray-600')}>
              <Trend mph={t.trendMph} />
            </div>
            <div className="mt-1 text-xs text-gray-600">{`PR ${formatDate(t.prDate)}`}</div>
          </div>
        );
      })}
    </div>
  );
}

function RepRow({ session, rep, grouped, unit, reviews, onAdd, bestKeys }: {
  session: FlySession; rep: FlyRep; grouped: boolean; unit: SprintUnit; reviews: PlaceableReview[]; onAdd?: RunReviews['onAdd'];
  /** Cells (`${session.key}/${rep.key}|${column}`) holding the all-time best of their segment or Top mph (`|mph`) column */
  bestKeys: Set<string>;
}) {
  const source = SOURCE_LABEL[session.source];
  const segment = (leg: FlyLeg | undefined) => (leg ? leg.time.toFixed(2) : '–');
  const lead = (
    <>
      <TableHead scope="row" className="whitespace-nowrap font-normal text-foreground">
        {grouped ? <span className="sr-only">{formatDate(session.date)}</span> : formatDate(session.date)}
      </TableHead>
      <TableCell className={cn('whitespace-nowrap', grouped && 'pl-6')}>
        <div>
          {flyLabel(rep)}
          <RunReviewActions
            reviews={reviews}
            date={session.date}
            onAdd={onAdd && (() => onAdd(reviewTarget(session.date, rep.runId, session.organizationId)))}
          />
        </div>
        {source && <div className="text-xs text-gray-600">{source}</div>}
      </TableCell>
    </>
  );
  // Fastest 10 yd split; '–' for a Flying 20 whose splits are missing
  const bestTop = bestKeys.has(`${session.key}/${rep.key}|mph`);
  const top = (
    <TableCell
      data-column={unit === 'YD' ? 'top' : undefined}
      data-best={bestTop ? 'true' : undefined}
      title={bestTop ? `All-time best · ${flyLabel(rep)} · ${formatDate(session.date)}` : undefined}
      className={cn('text-right tabular-nums font-medium', bestTop && 'font-bold whitespace-nowrap')}
    >
      {formatMph(rep.topMph)}
      {bestTop && <BestMark />}
    </TableCell>
  );
  // A 10 m fly has no run-in, so the yard segment and Other run-in columns do not apply
  if (unit === 'M') return <TableRow>{lead}{top}</TableRow>;
  return (
    <TableRow>
      {lead}
      <TableCell data-column="0-10" className="text-right text-gray-500">–</TableCell>
      {SEGMENTS.map(s => {
        const isBest = bestKeys.has(`${session.key}/${rep.key}|${s}`);
        return (
          <TableCell
            key={s}
            data-column={s}
            data-fly={rep.columns[s] ? 'true' : undefined}
            data-best={isBest ? 'true' : undefined}
            title={isBest ? `All-time best · ${flyLabel(rep)} · ${formatDate(session.date)}` : undefined}
            // nowrap: the star must stay beside the time in the narrow fixed-width column
            className={cn('text-right tabular-nums', rep.columns[s] && FLY_TINT, isBest && 'font-bold whitespace-nowrap')}
          >
            {segment(rep.columns[s])}
            {isBest && <BestMark />}
          </TableCell>
        );
      })}
      {top}
      <TableCell
        data-column="other"
        data-fly={rep.other.length > 0 ? 'true' : undefined}
        className={cn('tabular-nums whitespace-nowrap', rep.other.length > 0 && FLY_TINT)}
      >
        {rep.other.length === 0 ? '–' : rep.other.map(l => <div key={l.from}>{`${l.from}–${l.to} yd · ${l.time.toFixed(2)}`}</div>)}
      </TableCell>
    </TableRow>
  );
}

function FlyHistory({ sessions, unit, runReviews, bestKeys }: { sessions: FlySession[]; unit: SprintUnit; runReviews?: RunReviews; bestKeys: Set<string> }) {
  const yards = unit === 'YD';
  // A rep is a row: one list of every shown rep, newest session first, so a session-only review lands on its first rep
  const placed = useMemo(
    () => (runReviews ? placeReviews(sessions.flatMap(s => s.reps.map(r => ({ key: `${s.key}/${r.key}`, date: s.date, runId: r.runId, organizationId: s.organizationId }))), runReviews.reviews, runReviews.knownRunIds) : null),
    [sessions, runReviews],
  );
  const repRow = (s: FlySession, r: FlyRep, grouped: boolean) => (
    <RepRow key={r.key} session={s} rep={r} grouped={grouped} unit={unit} reviews={placed?.get(`${s.key}/${r.key}`) ?? []} onAdd={runReviews?.onAdd} bestKeys={bestKeys} />
  );
  return (
    <>
      {/* Fixed widths and a minimum width, so the table scrolls sideways inside its box on a phone */}
      <Table aria-label="Fly drill history" className={cn('table-fixed', yards ? 'min-w-[840px]' : 'min-w-[560px]')}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className={yards ? 'w-[13%]' : 'w-[22%]'}>Date</TableHead>
            <TableHead scope="col" className={yards ? 'w-[23%]' : 'w-[58%]'}>Fly</TableHead>
            {yards && (
              <>
                <TableHead scope="col" className="w-[7%] text-right text-gray-500">0–10</TableHead>
                <TableHead scope="col" className="w-[9%] text-right">10–20</TableHead>
                <TableHead scope="col" className="w-[9%] text-right">20–30</TableHead>
                <TableHead scope="col" className="w-[9%] text-right">30–40</TableHead>
              </>
            )}
            {/* An average over the 10 yd (or m) fly, not peak speed */}
            <TableHead scope="col" className={cn('text-right', yards ? 'w-[11%]' : 'w-[20%]')}>{`Top 10 ${yards ? 'yd' : 'm'} mph`}</TableHead>
            {yards && <TableHead scope="col" className="w-[19%]">Other run-in</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map(s =>
            s.single ? (
              repRow(s, s.reps[0], false)
            ) : (
              <Fragment key={s.key}>
                <TableRow className="bg-gray-100 hover:bg-gray-100">
                  <TableHead scope="row" className="whitespace-nowrap font-bold text-foreground">{formatDate(s.date)}</TableHead>
                  <TableCell colSpan={yards ? 5 : 1} className="font-medium text-gray-700">
                    {s.bestTopMph === null
                      ? reps(s.repCount)
                      : `${reps(s.repCount)} · best ${formatMph(s.bestTopMph)} mph · lowest ${formatMph(s.lowestTopMph)} mph · lowest is ${s.lowestPctOfBest}% of best`}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-bold">{formatMph(s.bestTopMph)}</TableCell>
                  {yards && <TableCell />}
                </TableRow>
                {s.reps.map(r => repRow(s, r, true))}
              </Fragment>
            ),
          )}
        </TableBody>
      </Table>
      {unit === 'M' ? (
        <p className="mt-3 text-sm text-gray-600">
          Top 10 m mph is the average speed over the 10 m fly. A session line gives the reps on that date, the best and
          lowest Top 10 m mph, and the lowest as a % of the best.
          {bestKeys.size > 0 && ' ★ marks the all-time best.'}
        </p>
      ) : (
        <p className="mt-3 text-sm text-gray-600">
          A 10 yd fly “from N” has N yards of run-in before the timed 10 yd, and its time sits under the dash segment
          it covers (0–10 stays blank: a fly never times the start). Flies from a 5 or 15 yd run-in (5–15, 15–25) do
          not line up with those columns and are listed under Other run-in. A 20 yd fly is one timed 20 yd after a 20
          yd run-in: its time is in the Fly column and its two 10 yd splits fill 20–30 and 30–40. Tinted cells are
          timed 10 yd. Top 10 yd mph is the fastest 10 yd in the rep. A session line gives the reps on that date, the
          best and lowest Top 10 yd mph, and the lowest as a % of the best (a coach can stop a session when reps fall
          below about 97% of best). Reps within a session are not listed in run order.
          {bestKeys.size > 0 && ' ★ marks the all-time best in each segment and Top mph column.'}
        </p>
      )}
    </>
  );
}

export function FlyingRunsCard({ measurements, flyRows, className, reportMode = false, cappedFrom, runReviews }: FlyingRunsCardProps) {
  const rows = useMemo(() => flyRows ?? toFlyRunRows(measurements ?? []), [flyRows, measurements]);
  const summaries = useMemo(() => ({ YD: summarizeFlyDrills(rows, 'YD'), M: summarizeFlyDrills(rows, 'M') }), [rows]);
  const [picked, setPicked] = useState<SprintUnit | null>(null);
  const [range, setRange] = useState<SprintRange>('12m');
  const [collapsed, setCollapsed] = useCollapsedCard('athletemetrics:card-collapsed:flying-runs');

  const newest = (unit: SprintUnit) =>
    rows.reduce<string | undefined>((d, r) => ((unit === 'M') === (r.metric === 'FLY10M_TIME') && (!d || r.date > d) ? r.date : d), undefined);
  const newestM = summaries.M ? newest('M') : undefined;
  const newestYd = summaries.YD ? newest('YD') : undefined;
  const defaultUnit: SprintUnit = newestM !== undefined && (newestYd === undefined || newestM > newestYd) ? 'M' : 'YD';
  const unit: SprintUnit = picked && summaries[picked] ? picked : defaultUnit;
  // The range only limits what is shown: the best marks come from every session
  const allSessions = useMemo(() => (reportMode ? [] : groupFlyDrills(rows, unit)), [rows, unit, reportMode]);
  const sessions = useMemo(() => filterSessionsByRange(allSessions, range, localDateString()), [allSessions, range]);
  const bestKeys = useMemo(() => bestFlyColumnKeys(allSessions), [allSessions]);

  if (!summaries.YD && !summaries.M) return null;
  const hasBoth = !!summaries.YD && !!summaries.M;

  const title = (
    <div className="flex items-baseline gap-2">
      <h2 className="text-xl font-semibold text-gray-900">Flying runs</h2>
      <span className="text-sm text-gray-600">Max velocity</span>
    </div>
  );

  // Keep this early return before any use of `collapsed`: a report never collapses, whatever the stored state
  if (reportMode) {
    return (
      <Card className={cn('bg-white', className)}>
        <CardHeader>{title}</CardHeader>
        <CardContent className="space-y-6">
          {(['YD', 'M'] as const).map(u => {
            const summary = summaries[u];
            if (!summary) return null;
            return (
              <div key={u} className="space-y-3">
                {hasBoth && <h3 className="text-lg font-medium text-gray-900">{UNIT_NAME[u]}</h3>}
                <div data-report-chart={`flyRuns:${u}:tiles`} data-report-chart-title={`Flying runs — ${UNIT_NAME[u]}`} className="bg-white">
                  <FlyTiles summary={summary} />
                  {cappedFrom && <p className="mt-2 text-sm text-gray-600">{`From ${formatDate(cappedFrom)}: older runs are not included (that day may be incomplete).`}</p>}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    );
  }

  const summary = summaries[unit]!;
  // No rep with a 10 yd split (only Flying 20 drills): fall back to the best 20 yd fly
  const fly20 = summary.tiles.find(t => t.kind === 'fly20');
  const best =
    summary.headline.bestTopMph !== null
      ? `Best ${formatMph(summary.headline.bestTopMph)} mph · `
      : fly20
        ? `Best 20 yd fly ${formatMph(fly20.bestMph)} mph · `
        : '';
  // "(all time)" means every row the page loaded: /api/measurements returns at most 1000 (same as the Sprint card)
  const headline = `${best}${reps(summary.headline.repCount)} (all time)`;

  return (
    <Collapsible open={!collapsed} onOpenChange={(open) => setCollapsed(!open)} asChild>
      <Card className={cn('bg-white', className)}>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="shrink-0">
            <div className="flex items-baseline gap-2">
              <h2 className="text-xl font-semibold text-gray-900">
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="flex items-center gap-2 whitespace-nowrap rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronDown className={cn('h-5 w-5 text-gray-600 transition-transform', collapsed && '-rotate-90')} aria-hidden />
                    Flying runs
                  </button>
                </CollapsibleTrigger>
              </h2>
              <span className="whitespace-nowrap text-sm text-gray-600">Max velocity</span>
            </div>
            {collapsed && <p className="mt-1 text-sm text-gray-600 tabular-nums">{headline}</p>}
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
          <CardContent className="space-y-4">
            <FlyTiles summary={summary} />
            <h3 className="text-base font-semibold text-gray-900">Fly drill history</h3>
            {sessions.length === 0 ? (
              <div className="flex flex-col items-start gap-2 py-2">
                <p className="text-gray-700">{`No runs in the ${RANGE_LABEL[range].toLowerCase()}`}</p>
                <Button variant="outline" size="sm" onClick={() => setRange('all')}>Show all time</Button>
              </div>
            ) : (
              <FlyHistory sessions={sessions} unit={unit} runReviews={runReviews} bestKeys={bestKeys} />
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
