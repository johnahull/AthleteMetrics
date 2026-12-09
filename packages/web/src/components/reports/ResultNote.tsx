import { Badge } from "@/components/ui/badge";
import { reportGrowthLine } from "@shared/result-note-copy";
import type { MetricResultNote } from "@/types/report-types";

const CHIP: Record<MetricResultNote["band"], { label: string; className: string }> = {
  ahead: { label: "Ahead", className: "bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100" },
  near: { label: "Near", className: "bg-sky-100 text-sky-800 border-sky-200 hover:bg-sky-100" },
  // Neutral grey on purpose: Behind is never red
  behind: { label: "Behind", className: "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-100" },
};

/** Status chip plus one muted note line (AM-FEAT-033). Renders nothing when the report predates result notes. */
export function ResultNote({ result }: { result?: MetricResultNote }) {
  if (!result || result.hidden) return null;
  const chip = CHIP[result.band];
  return (
    <div className="mb-2" data-testid="result-note">
      <Badge variant="outline" className={chip.className} data-testid="result-chip">{chip.label}</Badge>
      {result.note && <p className="mt-1 text-xs text-muted-foreground" data-testid="result-note-text">{result.note}</p>}
    </div>
  );
}

/** The growth-timing line, shown once under an individual report's metrics table (AM-FEAT-033). */
export function ResultGrowthLine({ athlete }: { athlete?: { resultNotes?: Record<string, MetricResultNote>; resultNotesGrowthLine?: boolean } }) {
  const line = reportGrowthLine(athlete?.resultNotesGrowthLine, athlete?.resultNotes);
  return line ? <p className="mt-2 text-xs text-muted-foreground" data-testid="growth-line">{line}</p> : null;
}
