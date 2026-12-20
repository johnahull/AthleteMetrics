/**
 * measurements.age is a stored copy derived from users.birth_date. This is the one place that derives it.
 */
import { sql, type SQL } from 'drizzle-orm';
import { measurements, users } from '@shared/schema';
import type { db } from '../db';
import { ageAtDate } from '../services/eval-report/tier-match';

/** Completed years on the measurement date; 0 when the birth date is unknown (the column is NOT NULL). */
export function measurementAge(birthDate: string | null | undefined, date: string): number {
  return (birthDate && ageAtDate(birthDate, calendarDay(date))) || 0;
}

/** YYYY-MM-DD of a date string; the API also lets through forms like 03/10/2026, which Postgres accepts. */
function calendarDay(date: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(date)) return date.slice(0, 10);
  const d = new Date(date);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/**
 * Re-derive the stored age of the selected rows. Run it in the transaction that changed the birth date
 * (users row first, then measurements) or moved the rows.
 * `keepWhenUnknown`: for moved rows, keep the current age if the athlete has no birth date.
 */
export async function recalculateMeasurementAges(
  executor: Pick<typeof db, 'update'>,
  where: SQL,
  { keepWhenUnknown = false }: { keepWhenUnknown?: boolean } = {},
): Promise<void> {
  await executor
    .update(measurements)
    .set({
      age: sql`COALESCE((SELECT EXTRACT(YEAR FROM age(${measurements.date}, ${users.birthDate}))::int FROM ${users} WHERE ${users.id} = ${measurements.userId}), ${keepWhenUnknown ? measurements.age : sql`0`})`,
    })
    .where(where);
}
