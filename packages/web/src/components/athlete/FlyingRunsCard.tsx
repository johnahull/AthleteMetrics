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
  filterSessionsByRange,
  formatMph,
  groupFlyDrills,
  summarizeFlyDrills,
  type FlyLeg,
  type FlyRep,
  type FlyRunMeasurement,
  type FlySession,
  type FlySummary,
} from '@/utils/fly-runs';
import { toFlyRunRows, type FlyRunSourceRow } from '@/utils/fly-run-rows';

interface FlyingRunsCardProps {
  /** Live pages: the athlete's raw measurement rows; fly drills are picked out, unverified and derived ones dropped */
  measurements?: FlyRunSourceRow[];
  /** Reports: the payload's fly drill rows */
  flyRows?: FlyRunMeasurement[];
  className?: string;
  /**
   * Report section (family-facing): tiles only, both units one after the other, no history, no manual flies. Each
   * unit's tiles carry data-report-chart so the PDF capture takes them as an image.
   */
  reportMode?: boolean;
}

const UNIT_NAME: Record<SprintUnit, string> = { YD: 'Yards', M: 'Meters' };

const RANGE_LABEL: Record<SprintRange, string> = { '6m': 'Last 6 months', '12m': 'Last 12 months', all: 'All time' };

const SEGMENTS = ['10-20', '20-30', '30-40'] as const;

const SOURCE_LABEL: Record<FlyRunMeasurement['source'], string | null> = { device: null, photo: 'Photo', manual: 'Manual entry' };

// Fly cells: green-100 behind gray-900 text is well above 4.5:1
const FLY_TINT = 'bg-green-100 text-gray-900';

const formatDate = (date: string) =>
  toCalendarDate(date)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) ?? date;

const formatTrend = (mph: number | null) => (mph === null ? '–' : `${mph < 0 ? '−' : '+'}${Math.abs(mph).toFixed(1)} mph`);

const reps = (n: number) => `${n} ${n === 1 ? 'rep' : 'reps'}`;

function flyLabel(rep: FlyRep): string {
  // A 10 m fly has no run-in
  if (rep.startsAt === null) return `10 m fly · ${rep.legs[0].time.toFixed(2)} s`;
  return `${rep.kind === 'zone20' ? '20 yd zone' : '10 yd fly'} · from ${rep.startsAt}`;
}

function FlyTiles({ summary }: { summary: FlySummary }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
      {summary.tiles.map(t => {
        const label = t.runInYd === null ? '10 m fly' : `${t.runInYd} yd run-in`;
        return (
          <div key={label} role="group" aria-label={label} className="rounded-lg border bg-gray-50 p-3">
            <div className="text-sm font-medium text-gray-600">{label}</div>
            <div className="text-2xl font-bold text-gray-900 tabular-nums whitespace-nowrap">{`${formatMph(t.bestMph)} mph`}</div>
            <div className="text-sm text-gray-700 tabular-nums">{`${t.bestTime.toFixed(2)} s`}</div>
            <div className={cn('text-sm font-medium tabular-nums', t.trendMph !== null && t.trendMph > 0 ? 'text-green-700' : 'text-gray-600')}>
              {formatTrend(t.trendMph)}
            </div>
            <div className="mt-1 text-xs text-gray-600">{`PR ${formatDate(t.prDate)}`}</div>
          </div>
        );
      })}
    </div>
  );
}

function RepRow({ session, rep, grouped }: { session: FlySession; rep: FlyRep; grouped: boolean }) {
  const source = SOURCE_LABEL[session.source];
  const segment = (leg: FlyLeg | undefined) => (leg ? leg.time.toFixed(2) : '–');
  return (
    <TableRow>
      <TableHead scope="row" className="whitespace-nowrap font-normal text-foreground">
        {grouped ? <span className="sr-only">{formatDate(session.date)}</span> : formatDate(session.date)}
      </TableHead>
      <TableCell className={cn('whitespace-nowrap', grouped && 'pl-7')}>
        <div>{flyLabel(rep)}</div>
        {source && <div className="text-xs text-gray-600">{source}</div>}
      </TableCell>
      <TableCell data-column="0-10" className="text-right text-gray-500">–</TableCell>
      {SEGMENTS.map(s => (
        <TableCell
          key={s}
          data-column={s}
          data-fly={rep.columns[s] ? 'true' : undefined}
          className={cn('text-right tabular-nums', rep.columns[s] && FLY_TINT)}
        >
          {segment(rep.columns[s])}
        </TableCell>
      ))}
      <TableCell className="text-right tabular-nums font-medium">{formatMph(rep.topMph)}</TableCell>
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

function FlyHistory({ sessions, unit }: { sessions: FlySession[]; unit: SprintUnit }) {
  return (
    <>
      {/* Fixed widths and a minimum width: the table scrolls sideways inside its box on a phone */}
      <Table aria-label="Fly drill history" className="table-fixed min-w-[840px]">
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-[13%]">Date</TableHead>
            <TableHead scope="col" className="w-[20%]">Fly</TableHead>
            <TableHead scope="col" className="w-[7%] text-right text-gray-500">0–10</TableHead>
            <TableHead scope="col" className="w-[9%] text-right">10–20</TableHead>
            <TableHead scope="col" className="w-[9%] text-right">20–30</TableHead>
            <TableHead scope="col" className="w-[9%] text-right">30–40</TableHead>
            {/* An average over the 10 yd (or m) fly, not peak speed */}
            <TableHead scope="col" className="w-[11%] text-right">{`Top 10 ${unit === 'YD' ? 'yd' : 'm'} mph`}</TableHead>
            <TableHead scope="col" className="w-[22%]">Other run-in</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map(s =>
            s.single ? (
              <RepRow key={s.key} session={s} rep={s.reps[0]} grouped={false} />
            ) : (
              <Fragment key={s.key}>
                <TableRow className="bg-gray-100 hover:bg-gray-100">
                  <TableHead scope="row" className="whitespace-nowrap font-bold text-foreground">{formatDate(s.date)}</TableHead>
                  <TableCell colSpan={5} className="font-medium text-gray-700">
                    {`${reps(s.repCount)} · best ${formatMph(s.bestTopMph)} mph · lowest ${formatMph(s.lowestTopMph)} mph · lowest is ${s.lowestPctOfBest}% of best`}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-bold">{formatMph(s.bestTopMph)}</TableCell>
                  <TableCell />
                </TableRow>
                {s.reps.map(r => (
                  <RepRow key={r.key} session={s} rep={r} grouped />
                ))}
              </Fragment>
            ),
          )}
        </TableBody>
      </Table>
      {unit === 'M' ? (
        <p className="mt-3 text-sm text-gray-600">
          A 10 m fly has no run-in on record, so it is not placed in the yard segment columns. Its Top 10 m mph is the
          average speed over the fly.
        </p>
      ) : (
        <p className="mt-3 text-sm text-gray-600">
          “From N” is the run-in: the yards run before the timed 10 begins. Each timed 10 yd sits under the dash
          segment it covers (0–10 stays blank: a fly never times the start), and a 20 yd zone fills two. Flies from a 5
          or 15 yd run-in (5–15, 15–25) do not line up with those columns and are listed under Other run-in. Tinted
          cells are the timed flies. A session line gives the reps on that date, the best and lowest Top 10 yd mph, and
          the lowest as a % of the best (a coach can stop a session when reps fall below about 97% of best). Reps within
          a session are not listed in run order.
        </p>
      )}
    </>
  );
}

export function FlyingRunsCard({ measurements, flyRows, className, reportMode = false }: FlyingRunsCardProps) {
  const rows = useMemo(() => {
    const all = flyRows ?? toFlyRunRows(measurements ?? []);
    // Family-facing reports: no manual entries
    return reportMode ? all.filter(r => r.source !== 'manual') : all;
  }, [flyRows, measurements, reportMode]);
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
  const sessions = useMemo(
    () => (reportMode ? [] : filterSessionsByRange(groupFlyDrills(rows, unit), range, localDateString())),
    [rows, unit, range, reportMode],
  );

  if (!summaries.YD && !summaries.M) return null;
  const hasBoth = !!summaries.YD && !!summaries.M;

  const title = (
    <div className="flex items-baseline gap-2">
      <h2 id="flying-runs-heading" className="text-xl font-semibold text-gray-900">Flying runs</h2>
      <span className="text-sm text-gray-600">Max velocity</span>
    </div>
  );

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
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    );
  }

  const summary = summaries[unit]!;
  const headline = `Best ${formatMph(summary.headline.bestTopMph)} mph · ${reps(summary.headline.repCount)}`;

  return (
    <Collapsible open={!collapsed} onOpenChange={(open) => setCollapsed(!open)} asChild>
      <Card className={cn('bg-white', className)}>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  aria-label={collapsed ? 'Expand Flying runs' : 'Collapse Flying runs'}
                  className="rounded-sm text-gray-600 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronDown className={cn('h-5 w-5 transition-transform', collapsed && '-rotate-90')} aria-hidden />
                </button>
              </CollapsibleTrigger>
              {title}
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
              <FlyHistory sessions={sessions} unit={unit} />
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
