/** Result notes (AM-FEAT-033), wording shared by the API renderers and the web views. */

/** Under this age a report adds the growth-timing line once, under the results. */
export const UNDER_16_AGE = 16;

export const UNDER_16_LINE = "Growth timing affects these results; compare to your own past tests first.";

/** The line applies to the whole report: an athlete under 16 with at least one result that carries a note. */
export function showGrowthLine(age: number | null | undefined, hasNote: boolean): boolean {
  return hasNote && typeof age === "number" && age < UNDER_16_AGE;
}
