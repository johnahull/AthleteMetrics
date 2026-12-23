import { Badge } from "@/components/ui/badge";
import { reportGrowthLine } from "@shared/result-note-copy";
import type { MetricResultNote, UnratedNote } from "@/types/report-types";

const CHIP: Record<MetricResultNote["band"], { label: string; className: string }> = {
  ahead: { label: "Ahead", className: "bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100" },
  near: { label: "Near", className: "bg-sky-100 text-sky-800 border-sky-200 hover:bg-sky-100" },
  // Neutral grey on purpose: Behind is never red
  behind: { label: "Behind", className: "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-100" },
};

interface ResultNoteProps {
  result?: MetricResultNote;
  /** A coach note on a metric without a status */
  unrated?: UnratedNote;
}

/** False when ResultNote renders nothing, so a table cell can show a dash instead. A metric has `result` or `unrated`, never both. */
export function hasResultNote({ result, unrated }: ResultNoteProps): boolean {
  return result ? !result.hidden : !!unrated?.note && !unrated.hidden;
}

/** Status chip (when the metric has a status) plus one muted note line (AM-FEAT-033). */
export function ResultNote({ result, unrated }: ResultNoteProps) {
  if (!hasResultNote({ result, unrated })) return null;
  const chip = result && CHIP[result.band];
  const note = (result ?? unrated)?.note;
  return (
    <div className="mb-2" data-testid="result-note">
      {chip && <Badge variant="outline" className={chip.className} data-testid="result-chip">{chip.label}</Badge>}
      {note && <p className="mt-1 text-xs text-muted-foreground" data-testid="result-note-text">{note}</p>}
    </div>
  );
}

/** The growth-timing line, shown once under an individual report's metrics table (AM-FEAT-033). */
export function ResultGrowthLine({ athlete }: { athlete?: { resultNotes?: Record<string, MetricResultNote>; unratedNotes?: Record<string, UnratedNote>; resultNotesGrowthLine?: boolean } }) {
  const line = reportGrowthLine(athlete?.resultNotesGrowthLine, athlete?.resultNotes, athlete?.unratedNotes);
  return line ? <p className="mt-2 text-xs text-muted-foreground" data-testid="growth-line">{line}</p> : null;
}
