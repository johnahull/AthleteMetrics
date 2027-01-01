import jsPDF from "jspdf";
import { autoTable } from "jspdf-autotable";
import { ArrowUpDown, ArrowUp, ArrowDown } from "lucide-react";
import { formatValueWithUnit } from "@/lib/metrics";
import { formatMeasurement, formatRecorded, type MeasurementFormat } from "@shared/duration-format";

export interface GridColumn {
  code: string;
  label: string;
  lowerIsBetter: boolean;
  format?: MeasurementFormat;
}

export interface GridRow {
  user: any;
  /** Best measurement per metric code */
  best: Record<string, any>;
}

const teamText = (user: any) =>
  user.teams?.length ? user.teams.map((t: any) => t.name).join(", ") : "Independent Athlete";

export const GRID_LEGEND = "— = no result recorded";

// Fewest decimals per unit: times are read in hundredths, jumps in tenths of an inch. A value stored with more
// (up to three) shows them.
const DECIMALS: Record<string, number> = { s: 2, in: 1 };

const cellText = (column: GridColumn, m: any) => {
  if (!m) return "—";
  const value = parseFloat(m.value);
  if (column.format) return formatMeasurement(value, column.format);
  // Times under a second (ground contact) always show all three.
  const decimals = m.units === "s" && value < 1 ? 3 : DECIMALS[m.units];
  return formatValueWithUnit(decimals === undefined ? value : formatRecorded(value, decimals), m.units);
};

/** One row per athlete, holding the best value of each column's metric (values may come from different runs). */
export function buildGridRows(measurements: any[], columns: GridColumn[]): GridRow[] {
  const byCode = new Map(columns.map((c) => [c.code, c]));
  const rows = new Map<string, GridRow>();
  for (const m of measurements) {
    const column = byCode.get(m.metric);
    if (!column) continue;
    let row = rows.get(m.user.id);
    if (!row) rows.set(m.user.id, (row = { user: m.user, best: {} }));
    const current = row.best[m.metric];
    const diff = current ? parseFloat(m.value) - parseFloat(current.value) : 0;
    if (!current || (column.lowerIsBetter ? diff < 0 : diff > 0)) row.best[m.metric] = m;
  }
  return [...rows.values()];
}

/** Name order by default. On a metric column "asc" means best first; athletes without a value stay last. */
export function sortGridRows(
  rows: GridRow[],
  columns: GridColumn[],
  sortColumn: string | null,
  direction: "asc" | "desc",
): GridRow[] {
  const sign = direction === "asc" ? 1 : -1;
  const column = columns.find((c) => c.code === sortColumn);
  const name = (r: GridRow) => r.user.fullName ?? "";
  return [...rows].sort((a, b) => {
    if (column) {
      const x = a.best[column.code];
      const y = b.best[column.code];
      if (!x || !y) return x ? -1 : y ? 1 : name(a).localeCompare(name(b));
      const diff = parseFloat(x.value) - parseFloat(y.value);
      return sign * (column.lowerIsBetter ? diff : -diff) || name(a).localeCompare(name(b));
    }
    const text = sortColumn === "team" ? (r: GridRow) => teamText(r.user) : name;
    return (sortColumn ? sign : 1) * text(a).localeCompare(text(b));
  });
}

export function exportGridPdf(rows: GridRow[], columns: GridColumn[], teamsLabel: string, headerLines: string[], fileName: string) {
  const pdf = new jsPDF({ orientation: "landscape" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  let y = 28;

  pdf.setFontSize(16);
  pdf.text("Results", pageWidth / 2, 18, { align: "center" });
  pdf.setFontSize(10);
  for (const line of headerLines) {
    for (const part of pdf.splitTextToSize(line, pageWidth - 28)) {
      pdf.text(part, 14, y);
      y += 5;
    }
  }

  autoTable(pdf, {
    startY: y + 2,
    head: [["Athlete", teamsLabel, ...columns.map((c) => c.label)]],
    body: rows.map((row) => [row.user.fullName, teamText(row.user), ...columns.map((c) => cellText(c, row.best[c.code]))]),
  });

  pdf.save(fileName);
}

interface MetricGridProps {
  rows: GridRow[];
  columns: GridColumn[];
  teamsLabel: string;
  sortColumn: string | null;
  sortDirection: "asc" | "desc";
  onSort: (column: string) => void;
}

export function MetricGrid({ rows, columns, teamsLabel, sortColumn, sortDirection, onSort }: MetricGridProps) {
  const heading = (key: string, label: string) => {
    // On a higher-is-better metric "best first" runs from high to low
    const flipped = columns.some((c) => c.code === key && !c.lowerIsBetter);
    const ascending = (sortDirection === "asc") !== flipped;
    const Icon = sortColumn !== key ? ArrowUpDown : ascending ? ArrowUp : ArrowDown;
    return (
      <th
        key={key}
        className="px-4 py-3"
        aria-sort={sortColumn !== key ? "none" : ascending ? "ascending" : "descending"}
      >
        <button type="button" className="flex items-center gap-2" onClick={() => onSort(key)}>
          {label}
          <Icon className="h-4 w-4" aria-hidden />
        </button>
      </th>
    );
  };

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full border-collapse" data-testid="metric-grid">
        <thead>
          <tr className="text-left text-sm font-medium text-gray-500 border-b">
            {heading("athlete", "Athlete")}
            {heading("team", teamsLabel)}
            {columns.map((c) => heading(c.code, c.label))}
          </tr>
        </thead>
        <tbody className="text-sm divide-y divide-gray-100">
          {rows.map((row) => (
            <tr key={row.user.id} className="hover:bg-gray-50">
              <td className="px-4 py-3">
                <div className="font-medium text-gray-900">{row.user.fullName}</div>
                <p className="text-gray-500 text-xs">Birth Year: {row.user.birthYear}</p>
              </td>
              <td className="px-4 py-3 text-gray-600">{teamText(row.user)}</td>
              {columns.map((c) => (
                <td key={c.code} className="px-4 py-3 font-mono text-gray-900">
                  {cellText(c, row.best[c.code])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
