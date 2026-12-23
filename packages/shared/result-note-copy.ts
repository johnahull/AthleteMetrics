/** Result notes (AM-FEAT-033), wording shared by the API renderers and the web views. */

/** Under this age a report adds the growth-timing line once, under the results. */
export const UNDER_16_AGE = 16;

export const UNDER_16_LINE = "Growth timing affects these results; compare to your own past tests first.";

/** The line applies to the whole report: an athlete under 16 with at least one result that carries a note. */
export function showGrowthLine(age: number | null | undefined, hasNote: boolean): boolean {
  return hasNote && typeof age === "number" && age < UNDER_16_AGE;
}

/** Individual reports: the line shown once under the metrics table, from the API's flag and the notes still visible. */
export function reportGrowthLine(
  flag: boolean | undefined,
  resultNotes: Record<string, { note?: string | null; hidden?: boolean }> | undefined,
  unratedNotes?: Record<string, { note?: string | null; hidden?: boolean }>,
): string | null {
  const visible = Object.values({ ...resultNotes, ...unratedNotes }).some((r) => !r.hidden && !!r.note);
  return flag && visible ? UNDER_16_LINE : null;
}
