/**
 * The one age calculation: completed calendar years. Dates are YYYY-MM-DD calendar dates (never parsed as UTC instants),
 * and a 29 February birthday turns on 1 March in other years. The COPPA functions in coppa-utils add their own
 * fail-closed parsing on top of completedYears.
 */
export type Ymd = [year: number, month: number, day: number];

/** Strict YYYY-MM-DD parse with a real calendar check (rejects 2012-02-30, 2013-02-29, 2012-04-31). */
export function parseYmd(text: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  // Date.UTC maps years 0-99 to 1900-1999, so setUTCFullYear keeps the year literal for the round trip.
  date.setUTCFullYear(y);
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? [y, mo, d] : null;
}

/** The local calendar day of an instant */
export const localYmd = (date: Date): Ymd => [date.getFullYear(), date.getMonth() + 1, date.getDate()];

export const completedYears = ([by, bm, bd]: Ymd, [oy, om, od]: Ymd): number =>
  oy - by - (om < bm || (om === bm && od < bd) ? 1 : 0);

/** Completed years at `onDate`. NaN unless both are well-formed YYYY-MM-DD (so "", "2012", datetimes are rejected). */
export function ageAtDate(birthDate: string, onDate: string): number {
  const birth = parseYmd(birthDate);
  const on = parseYmd(onDate);
  return birth && on ? completedYears(birth, on) : Number.NaN;
}

/**
 * Age today, for display and benchmark matching (not for consent or locks: use coppa-utils). From the birth date;
 * without a usable one, this year minus the birth year (may be one too high before the birthday). Null when unknown.
 */
export function currentAge(birthDate: string | null | undefined, birthYear?: number | null): number | null {
  const today = localYmd(new Date());
  const birth = birthDate ? parseYmd(birthDate) : null;
  const age = birth ? completedYears(birth, today) : birthYear ? today[0] - birthYear : null;
  return age === null || age < 0 ? null : age;
}
