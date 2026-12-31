/**
 * One 10/5 repeat hop attempt typed in by hand: the RSI with its average jump height and ground contact time.
 * The rows share calculationMetadata.runId. RSI is stored as typed, never calculated from the other two (0175).
 */

import { z } from 'zod';
import { isCalendarDate } from './run-entry';

export const HOP_RSI_CODE = 'RSI_105';
export const HOP_HEIGHT_CODE = 'RSI_105_HEIGHT';
export const HOP_GCT_CODE = 'RSI_105_GCT';

/** Short names used where the three are shown side by side */
export const HOP_SET_LABELS: Record<string, string> = {
  [HOP_RSI_CODE]: 'RSI',
  [HOP_HEIGHT_CODE]: 'height',
  [HOP_GCT_CODE]: 'contact',
};

const value = z.number().positive('Value must be greater than 0');

export const hopSetSchema = z.object({
  /** Made by the client, kept across retries, so a double submit is refused */
  setId: z.string().uuid(),
  athleteId: z.string().min(1, 'Choose an athlete'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date is required').refine(isCalendarDate, 'Not a real date'),
  rsi: value,
  // The catalog's limits (0175): catch millimetres and milliseconds, which the value check lets through
  height: value.max(40, 'Jump height is in inches, 40 at most').optional(),
  contactTime: value.max(1, 'Contact time is in seconds, for example 0.220').optional(),
  teamId: z.string().optional(),
  season: z.string().optional(),
  notes: z.string().max(1000, 'Notes cannot exceed 1000 characters').optional(),
}).refine((s) => s.height !== undefined || s.contactTime !== undefined, {
  message: 'A set needs a jump height or a contact time', path: ['height'],
});

export type HopSetInput = z.infer<typeof hopSetSchema>;
