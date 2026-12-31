import { segmentMph } from '@/utils/fly-runs';
import { segmentTime, sharedSegments } from '@/utils/run-comparison';
import type { SprintUnit } from '@/utils/sprint-runs';
import { RunLines } from './RunLines';
import type { Entry } from './SplitTable';

export function SpeedChart({ entries, unit }: { entries: Entry[]; unit: SprintUnit }) {
  const suffix = unit === 'YD' ? 'yd' : 'm';
  const segments = sharedSegments(entries.map(e => e.run));
  return (
    <div>
      <p className="mb-2 text-sm text-muted-foreground">
        Average speed over each segment every picked run has (mph). A segment average, not peak speed.
      </p>
      <RunLines
        label="Speed by segment, mph"
        columns={segments.map(s => `${s.from}–${s.to} ${suffix}`)}
        entries={entries}
        values={e => segments.map(s => {
          const time = segmentTime(e.run, s);
          return time === undefined ? undefined : segmentMph(s.to - s.from, time, unit) ?? undefined;
        })}
        format={v => v.toFixed(1)}
        axis="mph"
      />
    </div>
  );
}
