import { useState } from 'react';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { finalTime, gapAt, sharedGates, TOO_CLOSE_S } from '@/utils/run-comparison';
import type { SprintUnit } from '@/utils/sprint-runs';
import { Choice } from './Choice';
import { RunLines } from './RunLines';
import type { Entry } from './SplitTable';

/** The gate the "start from" option begins at: it takes the start stance out of the comparison */
export const LATE_START = 10;

export function useLateStart(entries: Entry[], suffix: string) {
  const [late, setLate] = useState(false);
  const gates = sharedGates(entries.map(e => e.run));
  const possible = gates.includes(LATE_START) && gates.some(g => g > LATE_START);
  const start = late && possible ? LATE_START : 0;
  const control = possible ? (
    <div className="flex items-center gap-2">
      <Checkbox id="late-start" checked={late} onCheckedChange={v => setLate(v === true)} />
      <Label htmlFor="late-start" className="text-sm">{`Start from ${LATE_START} ${suffix}`}</Label>
    </div>
  ) : null;
  return { start, control, gates: gates.filter(g => g > start) };
}

export function GapChart({ entries, unit }: { entries: Entry[]; unit: SprintUnit }) {
  const suffix = unit === 'YD' ? 'yd' : 'm';
  const [chosen, setChosen] = useState<string>();
  const { start, control, gates } = useLateStart(entries, suffix);
  const reference = entries.find(e => e.id === chosen) ?? entries.reduce((a, b) => (finalTime(b.run) < finalTime(a.run) ? b : a));
  const signed = (v: number) => (Math.abs(v) < 0.005 ? 'even' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`);
  // Rounded first, so a gap shown as 0.05 is always marked
  const tooClose = (v: number) => Math.abs(v) >= 0.005 && Math.abs(Number(v.toFixed(2))) <= TOO_CLOSE_S;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4">
        <Choice label="Compared with" value={reference.id} onChange={setChosen} options={entries.map(e => [e.id, e.name])} />
        {control}
      </div>
      <p className="text-sm text-muted-foreground">
        {`Seconds against ${reference.name} at each gate. Above zero (+) is ahead, below (−) is behind. ≈ within ${TOO_CLOSE_S.toFixed(2)} s, too close to call.`}
      </p>
      <RunLines
        label="Gap at each gate"
        columns={[`${start} ${suffix}`, ...gates.map(g => `${g} ${suffix}`)]}
        entries={entries}
        values={e => [0, ...gates.map(g => gapAt(e.run, reference.run, g, start))]}
        format={signed}
        tooClose={tooClose}
        axis="seconds"
      />
    </div>
  );
}
