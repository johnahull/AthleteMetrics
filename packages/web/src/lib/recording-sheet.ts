/**
 * Recording sheet for an event: a CSV / XLSX table with one row per athlete of the data-entry
 * grid and one column per metric that can be typed. Generated and read in the browser only;
 * values from a filled sheet are planned by recording-sheet-import.ts and saved through the grid.
 */
import { neutralizeCsvFormula } from "@shared/csv-sanitize";
import Papa from "papaparse";
import { format as formatDate } from "date-fns";
import { MQI_PATTERNS, MQI_TRANSITIONS, MQI_TOTAL_CODE, MQI_TRANSITION_TOTAL_CODE } from "@shared/mqi-entry-schema";
import type { MetricValueBounds } from "@shared/measurement-value-validation";
import { formatDurationExact } from "@shared/duration-format";
import { getEventMetricDisplay, type EventMetricWithSiteDetails } from "@/lib/event-metric-display";
import { toCalendarDate } from "@/utils/date-utils";

export const ATHLETE_ID_HEADER = "Athlete ID (do not edit)";
export const ATHLETE_NAME_HEADER = "Athlete";
export const MAX_SHEET_FILE_BYTES = 1024 * 1024;
export const MAX_SHEET_ROWS = 1000;
export const MAX_SHEET_COLUMNS = 200;
export const MAX_SHEET_ZIP_ENTRIES = 50;
export const MAX_SHEET_UNZIPPED_BYTES = 20 * 1024 * 1024;

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export interface SheetMetric {
  code: string;
  label: string;
  unit?: string;
  /** Value bounds for the import check; set for Movement Quality scores (0 is a valid score) */
  bounds?: MetricValueBounds;
  /** Time metric: written and read as m:ss, stored in seconds */
  duration?: boolean;
}

/** Movement Quality scores: whole numbers 0-3 (used when the event metric carries no bounds) */
export const MQ_SCORE_BOUNDS: MetricValueBounds = { validationMin: 0, validationMax: 3, decimalPrecision: 0 };
const MQ_SCORE_CODES = new Set([...MQI_PATTERNS, ...MQI_TRANSITIONS].map((m) => m.code));

type SheetSourceMetric = EventMetricWithSiteDetails & {
  metricDetails?: (NonNullable<EventMetricWithSiteDetails["metricDetails"]> & MetricValueBounds) | null;
};

/**
 * Movement Quality columns of the sheet, the same rows as the Movement Quality panel: the 8 patterns when the
 * event has any Movement Quality score, plus the 4 transitions when one of them is enabled. Labels are the
 * panel's; columns are matched by [CODE] on import anyway.
 */
export function sheetMqMetrics(enabledCodes: string[], metrics: SheetSourceMetric[] = []): SheetMetric[] {
  if (!enabledCodes.some((c) => MQ_SCORE_CODES.has(c))) return [];
  const withTransitions = MQI_TRANSITIONS.some((t) => enabledCodes.includes(t.code));
  return [...MQI_PATTERNS, ...(withTransitions ? MQI_TRANSITIONS : [])].map(({ code, label }) => {
    const details = metrics.find((m) => m.metricCode === code)?.metricDetails;
    const bounds =
      details?.validationMin !== undefined && details?.validationMin !== null
        ? { validationMin: details.validationMin, validationMax: details.validationMax ?? null, decimalPrecision: details.decimalPrecision ?? null }
        : MQ_SCORE_BOUNDS;
    return { code, label, unit: "0-3", bounds };
  });
}

/** Printed after the Event ID row of a sheet with pre-printed saved values */
export const SHEET_VALUES_NOTE =
  "Saved values are filled in. Change one to replace it (where several trials are saved, the change is added as a new trial); leave it as is to keep it. Clearing a cell does not delete a saved value.";

export interface SheetAthlete {
  userId: string;
  name: string;
  /** Saved value per metric code (the newest typed row), pre-printed in its cell */
  values?: Record<string, string>;
  /** Saved rows per metric code, for the "newest of N trials" notes */
  trials?: Record<string, number>;
}

export interface RecordingSheet {
  eventId: string;
  eventName: string;
  /** yyyy-mm-dd */
  eventDate: string;
  /** Printed on the PDF only; the CSV / XLSX layout has no location row */
  location?: string;
  metrics: SheetMetric[];
  athletes: SheetAthlete[];
}

/**
 * A cell read from an uploaded file: its text, a time-of-day cell (seconds after midnight, Excel's reading of
 * 7:15 typed into a General cell), or why it cannot be used (a date, a formula error)
 */
export type SheetCell = string | { error: string } | { time: number };

/** Why a metric gets no sheet column, or null when it can be typed on the sheet */
export function sheetExclusionReason(metric: EventMetricWithSiteDetails): string | null {
  if (metric.metricCode === MQI_TOTAL_CODE || metric.metricCode === MQI_TRANSITION_TOTAL_CODE) {
    return "calculated from the Movement Quality scores";
  }
  if (metric.metricDetails?.isDerived) return "calculated from other metrics";
  if (metric.metricDetails?.auxiliaryInputConfig) return "a paired-input metric and is not entered from a sheet";
  return null;
}

/** Event metrics without a sheet column, for the import's "column ignored" warnings */
export function sheetIgnoredMetrics(metrics: EventMetricWithSiteDetails[]) {
  return metrics.flatMap((m) => {
    const reason = sheetExclusionReason(m);
    return reason ? [{ code: m.metricCode, label: getEventMetricDisplay(m).label, reason }] : [];
  });
}

export function buildRecordingSheet(input: {
  event: { id: string; name: string; startDate: string | Date; location?: string | null };
  metrics: SheetSourceMetric[];
  athletes: SheetAthlete[];
}): RecordingSheet {
  const date = toCalendarDate(input.event.startDate);
  return {
    eventId: input.event.id,
    eventName: input.event.name,
    eventDate: date ? formatDate(date, "yyyy-MM-dd") : "",
    ...(input.event.location ? { location: input.event.location } : {}),
    // Typed metrics in event order, then the Movement Quality columns
    metrics: [
      ...input.metrics
        .filter((m) => sheetExclusionReason(m) === null && !MQ_SCORE_CODES.has(m.metricCode))
        .map((m) => {
          const { code, label, unit } = getEventMetricDisplay(m);
          return m.metricDetails?.displayFormat === "duration" ? { code, label, unit: "mm:ss", duration: true } : { code, label, unit };
        }),
      ...sheetMqMetrics(input.metrics.map((m) => m.metricCode), input.metrics),
    ],
    // Saved values of time metrics are pre-printed as m:ss
    athletes: input.athletes.map((a) => {
      if (!a.values) return a;
      const values = { ...a.values };
      input.metrics.forEach(({ metricCode, metricDetails }) => {
        const v = values[metricCode];
        if (metricDetails?.displayFormat === "duration" && v && Number.isFinite(Number(v))) {
          values[metricCode] = formatDurationExact(Number(v));
        }
      });
      return { ...a, values };
    }),
  };
}

export function metricHeader(metric: SheetMetric): string {
  return `${metric.label}${metric.unit ? ` (${metric.unit})` : ""} [${metric.code}]`;
}

export function isAthleteIdHeader(cell: SheetCell | undefined): boolean {
  const text = cellText(cell).toLowerCase();
  return text === ATHLETE_ID_HEADER.toLowerCase() || text === "athlete id";
}

/** A cell's text, trimmed and in one Unicode form (NFC), so "é" typed either way compares equal */
export function cellText(cell: SheetCell | undefined): string {
  return typeof cell === "string" ? cell.normalize("NFC").trim() : "";
}

/** Some cell of the sheet gets a pre-printed saved value */
export function hasPrintedValues(sheet: RecordingSheet): boolean {
  return sheet.athletes.some((a) => sheet.metrics.some((m) => !!a.values?.[m.code]));
}

/** The sheet as rows of text, the same for CSV and XLSX. The note row is there only with pre-printed values. */
export function recordingSheetTable(sheet: RecordingSheet): string[][] {
  return [
    ["Event", sheet.eventName],
    ["Date", sheet.eventDate],
    ["Event ID", sheet.eventId],
    ...(hasPrintedValues(sheet) ? [["Note", SHEET_VALUES_NOTE]] : []),
    [ATHLETE_ID_HEADER, ATHLETE_NAME_HEADER, ...sheet.metrics.map(metricHeader)],
    ...sheet.athletes.map((a) => [a.userId, a.name, ...sheet.metrics.map((m) => a.values?.[m.code] ?? "")]),
  ];
}

/** CSV with formula injection escaped (see neutralizeCsvFormula) */
export function recordingSheetToCsv(sheet: RecordingSheet): string {
  return Papa.unparse(recordingSheetTable(sheet).map((row) => row.map(neutralizeCsvFormula)));
}

/** XLSX with every cell written as text, so no cell can become a formula */
export async function recordingSheetToXlsx(sheet: RecordingSheet): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const table = recordingSheetTable(sheet);
  // 1-based row of the table header: 4, or 5 after the note row
  const headerRow = table.findIndex((row) => row[0] === ATHLETE_ID_HEADER) + 1;
  const worksheet = workbook.addWorksheet("Recording sheet", {
    views: [{ state: "frozen", xSplit: 2, ySplit: headerRow }],
  });
  table.forEach((row) => worksheet.addRow(row));
  worksheet.getRow(headerRow).font = { bold: true };
  worksheet.getColumn(1).width = 38;
  worksheet.getColumn(2).width = 28;
  sheet.metrics.forEach((metric, i) => {
    const column = worksheet.getColumn(i + 3);
    column.width = 18;
    // Text, so Excel keeps 7:15 as typed instead of turning it into 7 hours 15 minutes
    if (metric.duration) column.numFmt = "@";
  });
  for (let r = headerRow + 1; r <= worksheet.rowCount; r++) {
    worksheet.getCell(r, 1).font = { color: { argb: "FF808080" } };
  }
  sheet.athletes.forEach((athlete, a) => {
    sheet.metrics.forEach((metric, m) => {
      if (!athlete.values?.[metric.code]) return;
      const cell = worksheet.getCell(headerRow + 1 + a, m + 3);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE7E7E7" } };
      const trials = athlete.trials?.[metric.code] ?? 1;
      if (trials > 1) cell.note = `Newest of ${trials} saved trials`;
    });
  });
  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

export function recordingSheetFilename(sheet: RecordingSheet, ext: "csv" | "xlsx" | "pdf"): string {
  const slug =
    sheet.eventName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .slice(0, 60)
      .replace(/^-+|-+$/g, "") || "event";
  return `recording-sheet-${slug}${sheet.eventDate ? `-${sheet.eventDate}` : ""}.${ext}`;
}

export async function downloadRecordingSheet(sheet: RecordingSheet, format: "csv" | "xlsx" | "pdf"): Promise<void> {
  // The BOM makes Excel read the CSV as UTF-8 (accented names)
  const blob =
    format === "csv"
      ? new Blob(["﻿" + recordingSheetToCsv(sheet)], { type: "text/csv;charset=utf-8" })
      : format === "xlsx"
        ? new Blob([await recordingSheetToXlsx(sheet)], { type: XLSX_MIME })
        : new Blob([await (await import("./recording-sheet-pdf")).recordingSheetToPdf(sheet)], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = recordingSheetFilename(sheet, format);
    link.style.visibility = "hidden";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    // Some browsers start the download after click() returns; revoking at once can cancel it
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Checked before the file is read into memory */
export function checkSheetFile(file: { name: string; size: number }): string | null {
  if (!/\.(csv|xlsx)$/i.test(file.name)) return "Choose a .csv or .xlsx file (the recording sheet you downloaded).";
  if (file.size > MAX_SHEET_FILE_BYTES) return "The file is larger than 1 MB.";
  return null;
}

/** Row and column caps, checked after parsing */
export function checkSheetSize(rows: SheetCell[][]): string | null {
  if (rows.some((row) => row.length > MAX_SHEET_COLUMNS)) return `The sheet has more than ${MAX_SHEET_COLUMNS} columns.`;
  const header = rows.findIndex((row) => row.some(isAthleteIdHeader));
  if (header === -1) return null; // planSheetImport reports the missing header, which is the useful message
  const dataRows = rows.slice(header + 1).filter((row) => row.some((c) => typeof c !== "string" || c.trim() !== ""));
  if (dataRows.length > MAX_SHEET_ROWS) return `The sheet has more than ${MAX_SHEET_ROWS} rows of athletes.`;
  return null;
}

/** Rows of a CSV file; blank lines are kept so row numbers match the spreadsheet */
export function parseCsvSheet(text: string): SheetCell[][] {
  const result = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: false });
  const quoteError = result.errors.find((e) => e.type === "Quotes");
  if (quoteError) throw new Error("A quoted value is not closed (a \" is missing).");
  const rows = result.data;
  const last = rows[rows.length - 1];
  if (last && last.length === 1 && last[0] === "") rows.pop(); // the file's final newline
  return rows;
}

/** Day 0 of Excel's 1900 date system (as exceljs reads it) and of the 1904 system (Mac workbooks) */
const EXCEL_DAY_ZERO = [Date.UTC(1899, 11, 30), Date.UTC(1904, 0, 1)];

function readXlsxValue(value: unknown): SheetCell {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    // A time with no date is day 0 plus the time; exceljs builds it in UTC
    const day = Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
    if (EXCEL_DAY_ZERO.includes(day)) return { time: (value.getTime() - day) / 1000 };
    return { error: "A date is not a result value" };
  }
  if (typeof value !== "object") return String(value);
  const v = value as Record<string, unknown>;
  if ("formula" in v || "sharedFormula" in v) {
    return v.result === undefined || v.result === null
      ? { error: "Formula without a saved result (open and save the file in a spreadsheet app)" }
      : readXlsxValue(v.result);
  }
  if ("error" in v) return { error: `The cell shows an error (${v.error})` };
  if (Array.isArray(v.richText)) return v.richText.map((part: { text: string }) => part.text).join("");
  if ("text" in v) return String(v.text);
  return { error: "Unsupported cell content" };
}

/**
 * Refuse a zip (XLSX) with many parts or a large unpacked size before exceljs unpacks it.
 * shortcut: the sizes are the ones the zip declares (a crafted file can understate them); parsing
 * is client-side only, so a bomb can at worst hang this tab. Upgrade if sheets are ever parsed on the server.
 */
async function checkXlsxZip(data: ArrayBuffer): Promise<void> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(data); // reads the central directory; nothing is unpacked yet
  const entries = Object.values(zip.files);
  if (entries.length > MAX_SHEET_ZIP_ENTRIES) {
    throw new Error(`The file has more than ${MAX_SHEET_ZIP_ENTRIES} parts; a recording sheet has far fewer.`);
  }
  // uncompressedSize is not in JSZip's typings, but every loaded entry has it (from the central directory);
  // private JSZip field; when upgrading jszip re-verify this field name or the guard becomes a no-op (the 20 MB zip-guard test catches a rename)
  const unpacked = entries.reduce(
    (sum, entry) => sum + ((entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0),
    0,
  );
  // fail closed: a real workbook has more than 3 parts and unpacks to more than 0 bytes
  if (entries.length > 3 && unpacked === 0) {
    throw new Error("Could not check the size of this workbook (zip size check unavailable). Please export it again.");
  }
  if (unpacked > MAX_SHEET_UNZIPPED_BYTES) throw new Error("The file is larger than 20 MB when unpacked.");
}

/** Rows of the first worksheet of an XLSX file; a formula cell gives its saved result */
export async function parseXlsxSheet(data: ArrayBuffer): Promise<SheetCell[][]> {
  await checkXlsxZip(data);
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data);
  const worksheet = workbook.worksheets[0];
  const rows: SheetCell[][] = [];
  worksheet?.eachRow((row, rowNumber) => {
    const cells: SheetCell[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cells[col - 1] = readXlsxValue(cell.value);
    });
    rows[rowNumber - 1] = Array.from(cells, (c) => c ?? "");
  });
  return Array.from(rows, (row) => row ?? []);
}

/** Check, then read an uploaded sheet. Throws an Error with a message for the user. */
export async function readSheetFile(file: File): Promise<{ format: "csv" | "xlsx"; rows: SheetCell[][] }> {
  const problem = checkSheetFile(file);
  if (problem) throw new Error(problem);
  const format = /\.csv$/i.test(file.name) ? "csv" : "xlsx";
  try {
    const rows = format === "csv" ? parseCsvSheet(await file.text()) : await parseXlsxSheet(await file.arrayBuffer());
    return { format, rows };
  } catch (error) {
    throw new Error(`Could not read ${file.name}: ${error instanceof Error ? error.message : "not a valid file"}`);
  }
}
