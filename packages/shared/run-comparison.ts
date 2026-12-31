/** Compare runs across athletes (AM-FEAT-040): what the API accepts and returns. Coach / org admin only. */
import { z } from 'zod';
import type { SprintRunMeasurement, FlyRunSource } from './report-sprint-runs-types';

export const COMPARE_MAX_ATHLETES = 6;

export const headToHeadQuerySchema = z.object({
  athleteIds: z
    .string()
    .transform((value) => [...new Set(value.split(',').filter(Boolean))])
    .pipe(z.array(z.string().max(36)).min(1).max(COMPARE_MAX_ATHLETES)),
});

/** One verified dash or fly row. Never carries free-text notes, file names or who entered it. */
export interface ComparisonRow extends SprintRunMeasurement {
  /** 'device' only for a timing device import; an AI agent's entry is 'manual' */
  source: FlyRunSource;
  runIndex: number | null;
  /** When the run was timed, where the import recorded it */
  runAt: string | null;
  /** Age at the test date */
  age: number;
}

export interface ComparisonAthlete {
  id: string;
  name: string;
  gender: string | null;
  rows: ComparisonRow[];
  /** Set when the athlete has more rows than one response carries: the oldest date included */
  cappedFrom?: string;
}

export const flyBoardQuerySchema = z.object({
  teamId: z.string().max(36).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  unit: z.enum(['YD', 'M']).default('YD'),
});

export interface FlyBoardResponse {
  /** Days with a fly in the last 12 months, newest first */
  dates: string[];
  /** The day shown; null when there is none */
  date: string | null;
  athletes: ComparisonAthlete[];
}

export interface HeadToHeadResponse {
  athletes: ComparisonAthlete[];
}
