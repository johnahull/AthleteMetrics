import { segmentMph } from '@/utils/fly-runs';
import { segmentTime, sharedSegments, type Measure } from '@/utils/run-comparison';
import type { SprintUnit } from '@/utils/sprint-runs';
import { RunLines } from './RunLines';
import type { Entry } from './SplitTable';

export function SpeedChart({ entries, unit, measure }: { entries: Entry[]; unit: SprintUnit; measure: Measure }) {
  const speed = measure === 'speed';
  const suffix = unit === 'YD' ? 'yd' : 'm';
  const segments = sharedSegments(entries.map(e => e.run));
  return (
    <div>
      <p className="mb-2 text-sm text-muted-foreground">
        {speed
          ? 'Average speed over each segment every picked run has (mph). A segment average, not peak speed.'
          : 'Time over each segment every picked run has (seconds). Segments can differ in length, so compare athletes within one segment.'}
      </p>
      <RunLines
        label={speed ? 'Speed by segment, mph' : 'Time by segment, seconds'}
        columns={segments.map(s => `${s.from}–${s.to} ${suffix}`)}
        entries={entries}
        values={e => segments.map(s => {
          const time = segmentTime(e.run, s);
          return time === undefined || !speed ? time : segmentMph(s.to - s.from, time, unit) ?? undefined;
        })}
        format={v => v.toFixed(speed ? 1 : 2)}
        axis={speed ? 'mph' : 'seconds (faster ↑)'}
        reverse={!speed}
      />
    </div>
  );
}
