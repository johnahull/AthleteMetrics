import { useState } from 'react';
import { Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { markColumn, racePoints } from '@/utils/run-comparison';
import type { SprintUnit } from '@/utils/sprint-runs';
import { useLateStart } from './GapChart';
import { SERIES } from './series';
import type { Entry } from './SplitTable';

/** Race time is stretched by this, so a short sprint can be watched */
const SLOWED = 1.6;

/** Dots running the picked runs' gate times. With reduced motion they stand at the finish and only the times show. */
export function GhostRace({ entries, unit }: { entries: Entry[]; unit: SprintUnit }) {
  const suffix = unit === 'YD' ? 'yd' : 'm';
  const { start, control } = useLateStart(entries, suffix);
  // Plays count for one set of runs and one start gate; a new set waits for Play
  const shown = `${start}-${entries.map(e => e.run.id).join('-')}`;
  const [played, setPlayed] = useState({ shown, times: 0 });
  const plays = played.shown === shown ? played.times : 0;
  // No animation to start: the dots stand at the finish
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  const lanes = entries.map(e => ({ entry: e, points: racePoints(e.run, start) }));
  const finish = (l: (typeof lanes)[number]) => l.points[l.points.length - 1].time;
  const winner = Math.min(...lanes.map(finish));
  // Same band as the tables: near finishes have no winner
  const marks = markColumn(lanes.map(finish), entries[0].run.finalDistance - start);
  // A new set of runs or start gate is a new animation
  const race = `${plays}-${shown}`.replace(/[^a-zA-Z0-9-]/g, '');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4">
        {!still && (
          <Button variant="outline" size="sm" onClick={() => setPlayed({ shown, times: plays + 1 })}>
            <Play className="mr-1 h-4 w-4" aria-hidden />
            {plays === 0 ? 'Play' : 'Replay'}
          </Button>
        )}
        {control}
      </div>
      <p className="text-sm text-muted-foreground">
        {`Separate runs, not a head-to-head race. Slowed to ${SLOWED}× race time. Position is estimated between gates; only gate times are measured.`}
      </p>
      <style>
        {lanes.map((l, i) => `@keyframes race-${race}-${i}{${l.points.map(p => `${((p.time / finish(l)) * 100).toFixed(2)}%{left:${p.percent.toFixed(2)}%}`).join('')}}`).join('')}
        {'@media (prefers-reduced-motion: reduce){.race-dot{animation:none !important}}'}
      </style>
      <ol className="space-y-2">
        {lanes.map((l, i) => (
          <li key={l.entry.id} className="flex items-center gap-3">
            <span className="w-24 shrink-0 break-words text-sm font-medium sm:w-40">{l.entry.name}</span>
            <div aria-hidden className="relative h-10 flex-1 rounded-md bg-muted">
              <div className="absolute inset-y-0 left-4 right-4">
                <span
                  key={race}
                  className="race-dot absolute top-1.5 -ml-3.5 flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold text-white"
                  style={{
                    background: SERIES[l.entry.index].color,
                    left: plays === 0 && !still ? '0%' : '100%',
                    animation: plays === 0 ? undefined : `race-${race}-${i} ${(finish(l) * SLOWED).toFixed(2)}s linear both`,
                  }}
                >
                  {l.entry.name.charAt(0)}
                </span>
              </div>
            </div>
            <span className="w-28 shrink-0 text-right text-sm tabular-nums">
              {`${finish(l).toFixed(2)} s`}
              <span className="block text-xs text-muted-foreground">{marks[i] === 'fastest' ? 'fastest' : marks[i] === 'close' ? 'too close to call' : `+${(finish(l) - winner).toFixed(2)} s`}</span>
            </span>
          </li>
        ))}
      </ol>
      <div aria-hidden className="flex justify-between pl-28 pr-32 text-xs text-muted-foreground sm:pl-44">
        <span>{`${start} ${suffix}`}</span>
        <span>{`${entries[0].run.finalDistance} ${suffix}`}</span>
      </div>
    </div>
  );
}
