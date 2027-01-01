/**
 * A sprint run typed in by hand: a dash with optional gate splits, or a 10-yard / 10-metre fly.
 * Shared by the Add Run dialog and the run entry API.
 */

import { z } from 'zod';
import { FLY10_CODE_BY_RUN_IN_YD } from './fly-run-in';

export const DASH_CODES = [
  'DASH_10YD', 'DASH_20YD', 'DASH_30YD', 'DASH_40YD',
  'DASH_10M', 'DASH_20M', 'DASH_30M', 'DASH_40M',
] as const;

export const FLY_CODES: readonly string[] = [...Object.values(FLY10_CODE_BY_RUN_IN_YD), 'FLY10M_TIME'];

export const RUN_DRILL_CODES = [...DASH_CODES, ...FLY_CODES] as [string, ...string[]];

export const RUN_DRILL_LABELS: Record<string, string> = {
  ...Object.fromEntries(DASH_CODES.map((c) => {
    const { distance, unit } = parseDashCode(c)!;
    return [c, `${distance} ${unit === 'M' ? 'm' : 'yd'} dash`];
  })),
  ...Object.fromEntries(Object.entries(FLY10_CODE_BY_RUN_IN_YD).map(([runIn, c]) => [c, `10 yd fly (${runIn} yd run-in)`])),
  FLY10M_TIME: '10 m fly',
};

export function parseDashCode(code: string): { distance: number; unit: 'YD' | 'M' } | null {
  const m = /^DASH_(\d+)(YD|M)$/.exec(code);
  return m ? { distance: Number(m[1]), unit: m[2] as 'YD' | 'M' } : null;
}

/** Gate distances a split can be taken at, short of the dash itself. Fly runs have none. */
export function gateDistances(drillMetric: string): number[] {
  const dash = parseDashCode(drillMetric);
  if (!dash) return [];
  return (dash.unit === 'M' ? [10, 20, 30] : [5, 10, 20, 30]).filter((d) => d < dash.distance);
}

export const splitMetricCode = (drillMetric: string, distance: number): string =>
  `DASH_${distance}${parseDashCode(drillMetric)!.unit}`;

export const isCalendarDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};

const time = z.number().positive('Time must be greater than 0').max(999);

export const runEntrySchema = z
  .object({
    /** Made by the client, kept across retries, so a double submit is refused */
    runId: z.string().uuid(),
    athleteId: z.string().min(1, 'Choose an athlete'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date is required').refine(isCalendarDate, 'Not a real date'),
    drillMetric: z.enum(RUN_DRILL_CODES),
    finalTime: time,
    splits: z.array(z.object({ distance: z.number().int(), time })).max(4).default([]),
    /** Needed only when the athlete is on several teams; not used for event runs */
    teamId: z.string().optional(),
  })
  .superRefine((run, ctx) => {
    const allowed = gateDistances(run.drillMetric);
    const ordered = [...run.splits].sort((a, b) => a.distance - b.distance);
    let previous = { distance: 0, time: 0 };
    for (const split of ordered) {
      const fail = (message: string) =>
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['splits'], message });
      if (!allowed.includes(split.distance)) fail(`No ${split.distance} split on this run type`);
      else if (split.distance === previous.distance) fail(`The ${split.distance} split is entered twice`);
      else if (split.time <= previous.time) fail(`The ${split.distance} split must be later than the split before it`);
      else if (split.time >= run.finalTime) fail(`The ${split.distance} split must be less than the final time`);
      previous = split;
    }
  });

export type RunEntryInput = z.infer<typeof runEntrySchema>;
