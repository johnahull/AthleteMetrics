import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toCalendarDate } from '@/utils/date-utils';
import { allGates, gateTime, markColumn, segmentTime, sharedSegments, type CompareRun, type Mark, TOO_CLOSE_S } from '@/utils/run-comparison';
import type { SprintUnit } from '@/utils/sprint-runs';
import { Swatch } from './series';

export interface Entry { id: string; name: string; index: number; run: CompareRun }

export const shortDate = (date: string) =>
  toCalendarDate(date)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) ?? date;

function TimeCell({ time, mark }: { time: number | undefined; mark: Mark }) {
  return (
    <TableCell className={`whitespace-nowrap text-right tabular-nums ${mark ? 'bg-blue-50 font-semibold' : ''}`}>
      {time === undefined ? <><span aria-hidden>—</span><span className="sr-only">no time</span></> : time.toFixed(2)}
      {mark === 'fastest' && <><span aria-hidden> ★</span><span className="sr-only">, fastest</span></>}
      {mark === 'close' && <><span aria-hidden> ≈</span><span className="sr-only">, too close to call</span></>}
    </TableCell>
  );
}

/** Cumulative gate times, then the time between the gates every picked run has */
export function SplitTable({ entries, unit }: { entries: Entry[]; unit: SprintUnit }) {
  const suffix = unit === 'YD' ? 'yd' : 'm';
  const runs = entries.map(e => e.run);
  const gates = allGates(runs);
  // The first segment repeats the first gate column
  const segments = sharedSegments(runs).filter(s => s.from > 0);
  // No star on a gate some runs lack: the missing time could be the fastest
  const gateMarks = gates.map(d => {
    const times = runs.map(r => gateTime(r, d));
    return markColumn(times, times.includes(undefined) ? 0 : d);
  });
  const segmentMarks = segments.map(s => markColumn(runs.map(r => segmentTime(r, s)), s.to - s.from));

  return (
    <div>
      <p className="mb-2 text-sm text-muted-foreground">
        {`★ fastest · ≈ within ${TOO_CLOSE_S.toFixed(2)} s of the best, too close to call · times in seconds`}
      </p>
      <Table aria-label="Split times by athlete">
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="sticky left-0 z-10 bg-background">Athlete</TableHead>
            {gates.map(d => <TableHead key={d} scope="col" className="text-right">{`${d} ${suffix}`}</TableHead>)}
            {segments.map(s => <TableHead key={s.to} scope="col" className="text-right">{`${s.from}–${s.to} ${suffix}`}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((e, row) => (
            <TableRow key={e.id}>
              <TableHead scope="row" className="sticky left-0 z-10 whitespace-nowrap bg-background font-medium text-foreground">
                <Swatch index={e.index} />{e.name}
                <div className="text-xs font-normal text-muted-foreground">
                  {shortDate(e.run.date)}{e.run.source === 'device' ? '' : ' · typed in'}
                </div>
              </TableHead>
              {gates.map((d, i) => <TimeCell key={d} time={gateTime(e.run, d)} mark={gateMarks[i][row]} />)}
              {segments.map((s, i) => <TimeCell key={s.to} time={segmentTime(e.run, s)} mark={segmentMarks[i][row]} />)}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
