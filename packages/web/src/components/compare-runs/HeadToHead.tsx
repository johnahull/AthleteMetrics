/** The views that compare picked athletes' dash runs: they share the athletes, unit, distance and the run of each */
import { useMemo, useState } from 'react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useHeadToHead } from '@/lib/run-comparison-api';
import { localDateString } from '@/utils/sprint-runs';
import type { SprintUnit } from '@/utils/sprint-runs';
import { comparableRuns, compareWarnings, dashDistances, defaultRuns, finalTime, type RangeDays } from '@/utils/run-comparison';
import { AthletePicker, type Picked } from './AthletePicker';
import { SplitTable, shortDate, type Entry } from './SplitTable';

export type HeadToHeadView = 'splits';

export function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="flex items-center gap-2">
      <Label className="text-sm text-muted-foreground">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="w-auto min-w-[7rem]"><SelectValue /></SelectTrigger>
        <SelectContent>{options.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}

export function HeadToHead({ organizationId, view, picked, onPick }: {
  organizationId: string; view: HeadToHeadView; picked: Picked[]; onPick: (next: Picked[]) => void;
}) {
  const [unit, setUnit] = useState<SprintUnit>('YD');
  const [distance, setDistance] = useState<number>();
  const [range, setRange] = useState<RangeDays>(90);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const { data, isLoading, isError } = useHeadToHead(organizationId, picked.map(p => p.id));

  const byAthlete = useMemo(
    () => (data?.athletes ?? []).map(athlete => ({ athlete, runs: comparableRuns(athlete, unit) })),
    [data, unit],
  );
  const distances = useMemo(() => dashDistances(byAthlete.flatMap(a => a.runs)), [byAthlete]);
  const shownDistance = distance !== undefined && distances.includes(distance) ? distance : distances[0];
  const atDistance = byAthlete.map(a => ({ ...a, runs: a.runs.filter(r => r.finalDistance === shownDistance) }));
  const defaults = defaultRuns(atDistance.map(a => a.runs), localDateString(), range);

  const entries: Entry[] = [];
  const without: string[] = [];
  picked.forEach((p, index) => {
    const found = atDistance.find(a => a.athlete.id === p.id);
    const run = found?.runs.find(r => r.id === chosen[p.id]) ?? defaults.get(p.id);
    if (run) entries.push({ id: p.id, name: p.name, index, run });
    else without.push(p.name);
  });
  const genders = entries.map(e => data?.athletes.find(a => a.id === e.id)?.gender ?? null);
  const capped = (data?.athletes ?? []).filter(a => a.cappedFrom);
  const suffix = unit === 'YD' ? 'yd' : 'm';

  return (
    <div className="space-y-4">
      <AthletePicker organizationId={organizationId} picked={picked} onChange={onPick} />
      <div className="flex flex-wrap items-center gap-4">
        <Choice label="Units" value={unit} onChange={v => setUnit(v as SprintUnit)} options={[['YD', 'Yards'], ['M', 'Meters']]} />
        {distances.length > 0 && (
          <Choice label="Distance" value={String(shownDistance)} onChange={v => setDistance(Number(v))}
            options={distances.map(d => [String(d), `${d} ${suffix}`])} />
        )}
        <Choice label="Runs from" value={String(range)} onChange={v => setRange(Number(v) as RangeDays)}
          options={[['90', 'Last 90 days'], ['365', 'Last 12 months']]} />
      </div>

      {picked.length < 2 ? (
        <p className="text-sm text-muted-foreground">Add at least two athletes to compare.</p>
      ) : isError ? (
        <p role="alert" className="text-sm text-destructive">Could not load runs.</p>
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <>
          {without.length > 0 && (
            <p className="text-sm">{`No comparable run at this distance and range: ${without.join(', ')}.`}</p>
          )}
          {capped.map(a => <p key={a.id} className="text-sm">{`${a.name}: only runs since ${shortDate(a.cappedFrom!)} are included.`}</p>)}
          {entries.length > 0 && (
            <>
              <div className="flex flex-wrap gap-3">
                {entries.map(e => (
                  <Choice key={e.id} label={e.name} value={e.run.id} onChange={v => setChosen(c => ({ ...c, [e.id]: v }))}
                    options={atDistance.find(a => a.athlete.id === e.id)!.runs.map(r => [
                      r.id, `${shortDate(r.date)} · ${finalTime(r).toFixed(2)} s${r.source === 'device' ? '' : ' (typed in)'}`,
                    ])} />
                ))}
              </div>
              <ul className="list-disc rounded-md border border-amber-300 bg-amber-50 py-2 pl-8 pr-3 text-sm text-amber-900">
                {compareWarnings(entries.map(e => e.run), genders).map(w => <li key={w}>{w}</li>)}
              </ul>
              {view === 'splits' && <SplitTable entries={entries} unit={unit} />}
            </>
          )}
        </>
      )}
    </div>
  );
}
