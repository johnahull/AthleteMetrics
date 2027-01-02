import { useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useFlyBoard, useTeamOptions } from '@/lib/run-comparison-api';
import { formatMph, segmentMph } from '@/utils/fly-runs';
import { flyBoardRows, flyRunIns, markColumn, type Measure, TOO_CLOSE_S } from '@/utils/run-comparison';
import type { SprintUnit } from '@/utils/sprint-runs';
import { Choice } from './Choice';
import { shortDate } from './SplitTable';

const number = 'text-right tabular-nums whitespace-nowrap';

/** One day of 10 yd (or m) flies for a team */
export function FlyBoard({ organizationId, measure }: { organizationId: string; measure: Measure }) {
  const speed = measure === 'speed';
  const [team, setTeam] = useState('all');
  const [date, setDate] = useState<string>();
  const [unit, setUnit] = useState<SprintUnit>('YD');
  const [runIn, setRunIn] = useState<number | null>();
  const teams = useTeamOptions(organizationId);
  const { data, isLoading, isError, error } = useFlyBoard(organizationId, unit, team === 'all' ? undefined : team, date);

  const athletes = data?.athletes ?? [];
  const runIns = flyRunIns(athletes, unit);
  const shownRunIn = runIn !== undefined && runIns.includes(runIn) ? runIn : runIns[0];
  const rows = shownRunIn === undefined ? [] : flyBoardRows(athletes, unit, shownRunIn);
  const marks = markColumn(rows.map(r => r.best), 10);
  const suffix = unit === 'YD' ? 'yd' : 'm';
  // An average in mph is the speed of the average time
  const show = (seconds: number) => (speed ? formatMph(segmentMph(10, seconds, unit)) : seconds.toFixed(2));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4">
        <Choice label="Team" value={team} onChange={v => { setTeam(v); setDate(undefined); }} options={teams} />
        {data?.date && <Choice label="Date" value={data.date} onChange={setDate} options={data.dates.map(d => [d, shortDate(d)])} />}
        <Choice label="Units" value={unit} onChange={v => { setUnit(v as SprintUnit); setDate(undefined); }} options={[['YD', 'Yards'], ['M', 'Meters']]} />
        {runIns.length > 1 && (
          <Choice label="Run-in" value={String(shownRunIn)} onChange={v => setRunIn(Number(v))} options={runIns.map(r => [String(r), `${r} yd`])} />
        )}
      </div>
      {isError ? (
        <p role="alert" className="text-sm text-red-700">{`Could not load runs. ${error?.message ?? ''}`}</p>
      ) : isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">Loading...</p>
      ) : rows.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">{`No 10 ${suffix} fly in the last 12 months for this choice.`}</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {`10 ${suffix} fly${shownRunIn ? `, ${shownRunIn} yd run-in` : ''}. ★ fastest · ≈ time within ${TOO_CLOSE_S.toFixed(2)} s of the best, too close to call. `}
            {speed ? 'Average is the speed of the average time, and Spread is in time. ' : ''}
            {'Spread is slowest against best rep (3 or more reps). Reps without a time of day are listed fastest first. '}
            {'Some dash-derived flies imported before December 2026 may appear as real flies. Growth stage is not recorded.'}
          </p>
          <Table aria-label="Fly session board" scrollLabel="Fly session board">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="sticky left-0 z-10 bg-background">Athlete</TableHead>
                <TableHead scope="col">{`Reps (${speed ? 'mph' : 's'})`}</TableHead>
                {[`Best (${speed ? 'mph' : 's'})`, `Average (${speed ? 'mph' : 's'})`, 'Spread'].map(h => <TableHead key={h} scope="col" className="text-right">{h}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r, i) => (
                <TableRow key={r.id}>
                  <TableHead scope="row" className="sticky left-0 z-10 whitespace-nowrap bg-background font-medium text-foreground">
                    {r.name}
                    {r.typed && <div className="text-xs font-normal text-muted-foreground">includes typed in</div>}
                  </TableHead>
                  <TableCell className="tabular-nums">
                    <div className="flex flex-wrap gap-x-3">
                      {r.reps.map((t, n) => <span key={n} className="whitespace-nowrap">{`${r.ordered ? `${n + 1}: ` : ''}${show(t)}`}</span>)}
                    </div>
                  </TableCell>
                  <TableCell className={`${number} ${marks[i] ? 'bg-blue-50 font-semibold' : ''}`}>
                    {show(r.best)}
                    {marks[i] === 'fastest' && <><span aria-hidden> ★</span><span className="sr-only">, fastest</span></>}
                    {marks[i] === 'close' && <><span aria-hidden> ≈</span><span className="sr-only">, too close to call</span></>}
                  </TableCell>
                  <TableCell className={number}>{show(r.average)}</TableCell>
                  <TableCell className={number}>{r.spread === null ? <><span aria-hidden>—</span><span className="sr-only">under 3 reps</span></> : `${r.spread.toFixed(1)}%`}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </div>
  );
}
