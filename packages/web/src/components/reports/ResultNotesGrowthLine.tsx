import { UNDER_16_LINE } from "@shared/result-note-copy";
import type { IndividualAthleteData } from "@/types/report-types";

/** The under-16 growth-timing line, shown once under the results table and only when a result carries a note. */
export function ResultNotesGrowthLine({ athlete }: { athlete: Pick<IndividualAthleteData, "resultNotes" | "resultNotesGrowthLine"> }) {
  const hasNote = Object.values(athlete.resultNotes ?? {}).some((n) => !!n.note);
  if (!athlete.resultNotesGrowthLine || !hasNote) return null;
  return <p className="mt-3 text-xs text-muted-foreground">{UNDER_16_LINE}</p>;
}
