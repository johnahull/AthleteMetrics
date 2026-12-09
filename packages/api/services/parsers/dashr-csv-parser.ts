/**
 * Dashr CSV Parser
 *
 * Parses Dashr timing gate CSV exports into structured import data.
 * Handles multi-session CSVs, split extraction, drill type mapping,
 * and outlier detection. Every valid run is kept (numbered by runIndex);
 * readers pick the best per metric.
 */

import * as iconv from 'iconv-lite';
import { MetricType } from '@shared/schema/constants';
import type {
  DeviceImportParser,
  ParsedImportData,
  ParsedSessionData,
  ParsedAthleteResult,
  ParsedDrillResult,
  ParsedSplit,
} from './types';

// Required columns that must exist for a valid Dashr CSV
const REQUIRED_COLUMNS = ['Date', 'First Name', 'Last Name', 'Type', 'Final Time'];

// Outlier ranges: values outside these bounds are flagged
const OUTLIER_RANGES: Record<string, { min: number; max: number; label: string; mph?: true }> = {
  DASH_5YD: { min: 0.8, max: 2.5, label: '5yd split' },
  DASH_10YD: { min: 1.0, max: 4.0, label: '10yd dash' },
  DASH_20YD: { min: 2.0, max: 6.0, label: '20yd dash' },
  DASH_30YD: { min: 3.0, max: 8.0, label: '30yd dash' },
  DASH_40YD: { min: 4.0, max: 10.0, label: '40yd dash' },
  DASH_50YD: { min: 5.0, max: 12.5, label: '50yd dash' },
  DASH_60YD: { min: 6.0, max: 15.0, label: '60yd dash' },
  DASH_10M: { min: 1.0, max: 4.0, label: '10m dash' },
  DASH_20M: { min: 2.0, max: 6.0, label: '20m dash' },
  DASH_30M: { min: 3.0, max: 8.0, label: '30m dash' },
  DASH_40M: { min: 4.0, max: 10.0, label: '40m dash' },
  FLY10_TIME: { min: 0.8, max: 3.0, label: '10yd fly' },
  FLY10_TIME_RI5: { min: 0.8, max: 3.0, label: '10yd fly (5yd run-in)' },
  FLY10_TIME_RI10: { min: 0.8, max: 3.0, label: '10yd fly (10yd run-in)' },
  FLY10_TIME_RI15: { min: 0.8, max: 3.0, label: '10yd fly (15yd run-in)' },
  FLY10_TIME_RI30: { min: 0.8, max: 3.0, label: '10yd fly (30yd run-in)' },
  FLY10M_TIME: { min: 0.8, max: 3.0, label: '10m fly' },
  FLY20_TIME: { min: 1.6, max: 6.0, label: '20yd fly' },
  // 5-0-5 ranges differ by protocol: 5 yd is ~8.6% shorter than 5 m, so yard times run ~9% faster.
  AGILITY_505_M: { min: 1.5, max: 5.0, label: '505 agility (m)' },
  AGILITY_505_M_L: { min: 1.5, max: 5.0, label: '505 agility (m, L)' },
  AGILITY_505_M_R: { min: 1.5, max: 5.0, label: '505 agility (m, R)' },
  AGILITY_505_YD: { min: 1.3, max: 4.6, label: '505 agility (yd)' },
  AGILITY_505_YD_L: { min: 1.3, max: 4.6, label: '505 agility (yd, L)' },
  AGILITY_505_YD_R: { min: 1.3, max: 4.6, label: '505 agility (yd, R)' },
  AGILITY_5105: { min: 3.5, max: 8.0, label: '5-10-5 agility' },
  AGILITY_5105_L: { min: 3.5, max: 8.0, label: '5-10-5 agility (L)' },
  AGILITY_5105_R: { min: 3.5, max: 8.0, label: '5-10-5 agility (R)' },
  RSI: { min: 0.1, max: 4.0, label: 'RSI' },
  TOP_SPEED_MPH: { min: 10, max: 25, label: 'top speed', mph: true },
};

// Drill types whose DashR rows may leave Final Distance blank (the course length is fixed by the drill).
// Same type strings as mapDrillType.
const NO_DISTANCE_TYPES = new Set(['505 Agility Test', 'Pro Agility', '5-10-5']);

/**
 * Returns the unit suffix to use for dash/fly metric codes based on the row's Units column.
 * DashR exports "Imperial" or "Metric" in this field.
 */
function getDistanceUnit(row: DashrRow): 'YD' | 'M' {
  const units = (row['Units'] || '').trim().toLowerCase();
  return units === 'metric' ? 'M' : 'YD';
}

interface DashrRow {
  [key: string]: string;
}

/**
 * Parse a CSV line with RFC 4180 quote-aware splitting.
 * Handles quoted fields that may contain commas or escaped quotes.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (inQuotes) {
      if (ch === '"') {
        // Check for escaped quote ("")
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++; // skip next quote
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        fields.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
  }

  fields.push(current.trim());
  return fields;
}

/**
 * Detect if a buffer contains Windows-1252 specific bytes (0x80-0x9F range).
 * These byte values are valid in Windows-1252 but invalid in UTF-8 and ISO-8859-1,
 * making them a reliable signal for Windows-1252 encoding.
 */
function isLikelyWindows1252(buffer: Buffer): boolean {
  for (let i = 0; i < buffer.length; i++) {
    const byte = buffer[i];
    if (byte >= 0x80 && byte <= 0x9F) {
      return true;
    }
  }
  return false;
}

/**
 * Decode buffer to string, handling BOM stripping and Windows-1252 encoding.
 */
function normalizeBuffer(buffer: Buffer): string {
  let text: string;

  if (isLikelyWindows1252(buffer)) {
    text = iconv.decode(buffer, 'win1252');
  } else {
    text = buffer.toString('utf-8');
  }

  // Strip UTF-8 BOM
  if (text.charCodeAt(0) === 0xFEFF) {
    text = text.slice(1);
  }
  // Normalize line endings
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * Parse CSV text into array of row objects keyed by header names
 */
function parseRawCsv(text: string): DashrRow[] {
  const lines = text.split('\n').filter(line => line.trim());
  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]);
  const rows: DashrRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const row: DashrRow = {};
    headers.forEach((header, idx) => {
      row[header] = values[idx] || '';
    });
    rows.push(row);
  }

  return rows;
}

/**
 * Extract date portion from Dashr timestamp: "MM/DD/YYYY HH:mm:ss" → "YYYY-MM-DD".
 * Month and day may be one digit (a file re-saved in a spreadsheet). Null for anything else.
 */
function extractDateFromTimestamp(timestamp: string): string | null {
  const match = timestamp.match(/^(\d{1,2})\/(\d{1,2})\/([1-9]\d{3})(?!\d)/);
  if (!match) return null;
  const [, month, day, year] = match;
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  // Date rolls 02/30 over into March: only a real calendar date survives the round trip
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

/**
 * Dashr timestamp "MM/DD/YYYY HH:mm:ss" → "YYYY-MM-DDTHH:mm:ss" (sortable), or undefined
 */
function extractRunAt(timestamp: string): string | undefined {
  // Month and day may be one digit: DashR itself writes "12/3/2026 15:29:00"
  const match = timestamp.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return undefined;
  const [, month, day, year, hour, minute, second] = match;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${minute}:${second ?? '00'}`;
}

/**
 * Parse numeric value from Dashr speed format: "9.21 (MPH)" → 9.21
 */
export function parseSpeedValue(str: string): number | null {
  if (!str || !str.trim()) return null;
  const match = str.match(/([\d.]+)/);
  return match ? parseFloat(match[1]) : null;
}

/**
 * Parse a float, returning null for empty/zero/invalid values
 */
function parseFloat_(str: string): number | null {
  if (!str || !str.trim()) return null;
  const val = parseFloat(str);
  return isNaN(val) ? null : val;
}

// Start Distance (yd) of a 10-yard fly -> metric code. The code carries the run-in.
// Also the authority for YARD_FLY10 in device-import-duplicates.ts (a test keeps them equal).
// A Flying 20 (FLY20_TIME) is not a 10 yd fly and is not listed here.
export const FLY10_YD_BY_START: Record<number, string> = {
  5: MetricType.FLY10_TIME_RI5,
  10: MetricType.FLY10_TIME_RI10,
  15: MetricType.FLY10_TIME_RI15,
  20: MetricType.FLY10_TIME,
  30: MetricType.FLY10_TIME_RI30,
};

// "5, 10, 15, 20 or 30", for the unsupported Start Distance messages; follows FLY10_YD_BY_START
const SUPPORTED_STARTS_TEXT = (() => {
  const starts = Object.keys(FLY10_YD_BY_START);
  return `${starts.slice(0, -1).join(', ')} or ${starts[starts.length - 1]}`;
})();

/** A Flying row with a 0 or 1 run-in (in the row's units) is effectively a standing start, so it is a dash. */
function isZeroRunInFly(row: DashrRow): boolean {
  const start = parseFloat_(row['Start Distance']);
  return (row['Type'] || '').trim() === 'Flying' && (start === 0 || start === 1);
}

/** True for a yard Flying row over 10 yd, whose code depends on Start Distance. */
function isYardFly10(row: DashrRow): boolean {
  return (row['Type'] || '').trim() === 'Flying'
    && parseFloat_(row['Final Distance']) === 10
    && getDistanceUnit(row) === 'YD'
    && !isZeroRunInFly(row);
}

/** True for a yard Flying row over a 20 yd zone (a "Flying 20"), unless it is a standing start. */
function isYardTwoLegFly(row: DashrRow): boolean {
  return (row['Type'] || '').trim() === 'Flying'
    && getDistanceUnit(row) === 'YD'
    && parseFloat_(row['Final Distance']) === 20
    && !isZeroRunInFly(row);
}

/**
 * An isYardTwoLegFly row as one FLY20_TIME run (Final Time). With a gate at 10 it carries both 10 yd legs as splits:
 * FLY10_TIME (Split Time 1, yards 20-30) and FLY10_TIME_RI30 (Final - Split, yards 30-40). `problem` explains a
 * skipped row, `warning` dropped splits. parse() drops rows without a Final Time in validateRow first.
 */
function flying20(row: DashrRow): { value: number; splits: ParsedSplit[]; warning?: string } | { problem: string } {
  const start = parseFloat_(row['Start Distance']);
  if (start !== 20) {
    return { problem: `only a 20 yd run-in is supported (Start Distance "${(row['Start Distance'] || '').trim()}")` };
  }
  const final = parseFloat_(row['Final Time']);
  if (final === null || final <= 0) return { problem: 'Final Time is missing or invalid' };
  const split = parseFloat_(row['Split Time 1']);
  if (split === null || split <= 0 || parseFloat_(row['Split Distance 1']) !== 10) return { value: final, splits: [] };
  const second = parseFloat((final - split).toFixed(3));
  // A bad gate does not make the Final Time wrong: keep the run without splits
  if (second <= 0) return { value: final, splits: [], warning: 'Final Time must be after Split Time 1; splits skipped' };
  return {
    value: final,
    splits: [
      { metric: MetricType.FLY10_TIME, value: split, units: 's' },
      { metric: MetricType.FLY10_TIME_RI30, value: second, units: 's' },
    ],
  };
}

/**
 * Determine the metric code from a Dashr row based on Type + distances
 */
function mapDrillType(row: DashrRow): string | null {
  const type = isZeroRunInFly(row) ? 'Dash' : (row['Type'] || '').trim();
  const finalDist = parseFloat_(row['Final Distance']);
  const direction = (row['Direction'] || '').trim().toUpperCase();
  const unit = getDistanceUnit(row);

  switch (type) {
    case 'Dash': {
      // Map based on final distance — only known metric codes.
      // Unit suffix (YD vs M) is controlled by the row's Units column.
      if (finalDist === 10) return unit === 'M' ? MetricType.DASH_10M : MetricType.DASH_10YD;
      if (finalDist === 20) return unit === 'M' ? MetricType.DASH_20M : MetricType.DASH_20YD;
      if (finalDist === 30) return unit === 'M' ? MetricType.DASH_30M : MetricType.DASH_30YD;
      if (finalDist === 40) return unit === 'M' ? MetricType.DASH_40M : MetricType.DASH_40YD;
      // Yards only: there are no 50 m / 60 m codes
      if (finalDist === 50 && unit === 'YD') return MetricType.DASH_50YD;
      if (finalDist === 60 && unit === 'YD') return MetricType.DASH_60YD;
      // Unknown dash distance — return null so it's skipped with a warning,
      // rather than creating a non-standard metric code in the database.
      return null;
    }

    case 'Flying': {
      // Flying sprints over 10: meters -> FLY10M_TIME (run-in not modelled); yards ->
      // the code for the row's Start Distance (run-in), or null when missing/unsupported.
      if (finalDist === 10) {
        if (unit === 'M') return MetricType.FLY10M_TIME;
        const start = parseFloat_(row['Start Distance']);
        return start === null ? null : (FLY10_YD_BY_START[start] ?? null);
      }
      // Other flying distances aren't standard metrics
      return null;
    }

    case '505 Agility Test': {
      // Protocol (m vs yd) comes from the Units column; blank/unknown Units default to yards.
      const isLeft = direction === 'L' || direction === 'LEFT';
      const isRight = direction === 'R' || direction === 'RIGHT';
      if (unit === 'M') {
        if (isLeft) return MetricType.AGILITY_505_M_L;
        if (isRight) return MetricType.AGILITY_505_M_R;
        return MetricType.AGILITY_505_M;
      }
      if (isLeft) return MetricType.AGILITY_505_YD_L;
      if (isRight) return MetricType.AGILITY_505_YD_R;
      return MetricType.AGILITY_505_YD;
    }

    case 'Pro Agility':
    case '5-10-5': {
      if (direction === 'L' || direction === 'LEFT') return MetricType.AGILITY_5105_L;
      if (direction === 'R' || direction === 'RIGHT') return MetricType.AGILITY_5105_R;
      return MetricType.AGILITY_5105;
    }

    default:
      return null;
  }
}

/**
 * Extract split times from a Dashr row's columnar split pattern.
 * Dashr uses: Split Time 1 / Split Distance 1 (first gate)
 *             Start Time 2 / Split Distance 2 (second gate, cumulative)
 *             Start Time 3 / Split Distance 3 (third gate, cumulative)
 *             ... up to Start Time 6 / Split Distance 6
 */
function extractSplits(row: DashrRow): ParsedSplit[] {
  const splits: ParsedSplit[] = [];
  const unit = getDistanceUnit(row);

  // NOTE: metric codes are built by template literal below (`DASH_${dist}${unit}`).
  // Non-standard distances (e.g. a 15m split from an unusual DashR export) will
  // silently produce metric codes that don't exist in site_metrics — they pass
  // through to the measurements table (which has no FK on `metric`) but are
  // orphaned from org-level enablement. This is pre-existing behaviour for the
  // yards path and is retained for meters; if future exports ship unusual
  // distances, validate against a known-code allowlist here.

  // Split 1: uses "Split Time 1" / "Split Distance 1"
  const split1Time = parseFloat_(row['Split Time 1']);
  const split1Dist = parseFloat_(row['Split Distance 1']);
  if (split1Time && split1Time > 0 && split1Dist && split1Dist > 0) {
    const metric = `DASH_${split1Dist}${unit}`;
    splits.push({ metric, value: split1Time, units: 's' });
  }

  // Splits 2-6: use "Start Time N" / "Split Distance N" (cumulative times)
  for (let i = 2; i <= 6; i++) {
    const time = parseFloat_(row[`Start Time ${i}`]);
    const dist = parseFloat_(row[`Split Distance ${i}`]);
    if (time && time > 0 && dist && dist > 0) {
      const metric = `DASH_${dist}${unit}`;
      splits.push({ metric, value: time, units: 's' });
    }
  }

  return splits;
}

/**
 * Validate a single row for data quality
 */
function validateRow(row: DashrRow): string | null {
  const finalTime = parseFloat_(row['Final Time']);
  const finalDist = parseFloat_(row['Final Distance']);
  const type = (row['Type'] || '').trim();

  if (!type) return 'Missing drill type';
  if (finalTime === null || finalTime <= 0) return 'Invalid or missing final time';

  // For most drill types, final distance should be positive
  if (!NO_DISTANCE_TYPES.has(type) && (finalDist === null || finalDist <= 0)) {
    return 'Invalid or missing final distance';
  }

  return null; // valid
}

/**
 * Check if a measurement value is an outlier
 */
function checkOutlier(metric: string, value: number): string | null {
  const range = OUTLIER_RANGES[metric];
  if (!range) return null;
  if (range.mph) {
    if (value < range.min) return `${range.label} ${value} mph is unusually slow (< ${range.min} mph)`;
    if (value > range.max) return `${range.label} ${value} mph is unusually fast (> ${range.max} mph)`;
    return null;
  }
  if (value < range.min) return `${range.label} time ${value}s is unusually fast (< ${range.min}s)`;
  if (value > range.max) return `${range.label} time ${value}s is unusually slow (> ${range.max}s)`;
  return null;
}

/**
 * Derive FLY10M_TIME from an athlete's metric dash drill splits.
 *
 * FLY10M = time at 30 m − time at 20 m, both gates of the same row; Final Time
 * stands in for the 30 m gate only when the row has none. Meters only: yard flies
 * are derived by deriveYardFly10sForAthlete. When multiple candidates exist, picks the fastest.
 */
function deriveFly10MForAthlete(drills: ParsedDrillResult[]): ParsedDrillResult | null {
  const flyMetric = MetricType.FLY10M_TIME;
  const dash20 = 'DASH_20M';
  const dash30 = 'DASH_30M';
  const dash40 = 'DASH_40M';

  // Skip if athlete already has a direct measurement
  if (drills.some(d => d.metric === flyMetric)) return null;

  const candidates: { value: number; source: string }[] = [];

  for (const drill of drills) {
    if (!drill.splits || drill.splits.length === 0) continue;

    let time20: number | undefined;
    let time30: number | undefined;
    let source: string | undefined;

    if (drill.metric === dash30) {
      // 30(yd|m) dash: FLY10 = gate at 30 − gate at 20, both clocks of this one row. The
      // Final Time is only used when the row has no gate at 30 (it can differ from the gate by 0.01 s).
      const split20 = drill.splits.find(s => s.metric === dash20);
      if (split20) {
        time20 = split20.value;
        time30 = drill.splits.find(s => s.metric === dash30)?.value ?? drill.value;
        source = dash30;
      }
    } else if (drill.metric === dash40) {
      // 40(yd|m) dash: FLY10 = split at 30(yd|m) − split at 20(yd|m)
      const split20 = drill.splits.find(s => s.metric === dash20);
      const split30 = drill.splits.find(s => s.metric === dash30);
      if (split20 && split30) {
        time20 = split20.value;
        time30 = split30.value;
        source = dash40;
      }
    }

    if (time20 !== undefined && time30 !== undefined && source) {
      const fly10 = parseFloat((time30 - time20).toFixed(3));
      if (fly10 > 0) {
        candidates.push({ value: fly10, source });
      }
    }
  }

  if (candidates.length === 0) return null;

  // Pick fastest (lowest) FLY10
  const best = candidates.reduce((a, b) => (a.value <= b.value ? a : b));
  const outlierReason = checkOutlier(flyMetric, best.value);

  return {
    metric: flyMetric,
    value: best.value,
    units: 's',
    derivedFrom: `${best.source} splits`,
    runIndex: 0,
    ...(outlierReason ? { isOutlier: true, outlierReason } : {}),
  };
}

// mph per (yards per second) over 10 yd: 10 yd/s is 36000 yd/h, over 1760 yd/mi
const MPH_OVER_10_YD = 36000 / 1760;

/**
 * Derive every yard fly 10, the fly 20 (gate 20 to gate 40) and the top speed from the gates of an athlete's yard dashes.
 *
 * Any two gates of one dash row 10 yd apart bound a fly 10 whose run-in is the
 * start gate's distance (see FLY10_YD_BY_START). Final Time stands in for the gate at the
 * dash's own distance only when the row has none. Per code the fastest in-range candidate
 * wins (the fastest outlier only when none is in range), and a code the athlete already has
 * as a direct measurement is skipped. Yards only. Gates are limited to the splits parse()
 * keeps (known DASH_*YD codes: 5/10/20/30/40/50), so in practice 10-20, 20-30 and 30-40; a 60 yd dash
 * gives the same codes (there is no fly code for 40-50 or 50-60).
 *
 * TOP_SPEED_MPH is 36000/1760 / the fastest exact 10 yd gap between two gates of one row (every gap of a 60 counts).
 * Never a 5 yd gap (gate 5 to 10) and never the start leg (there is no gate at 0). Higher is better, so the fastest
 * speed wins; it is skipped when the athlete has a direct TOP_SPEED_MPH. Exported for that test only.
 */
export function deriveYardFly10sForAthlete(drills: ParsedDrillResult[]): ParsedDrillResult[] {
  // Direct codes: drills and their splits (a Flying 20 carries FLY10_TIME and FLY10_TIME_RI30 as splits)
  const have = new Set(drills.flatMap(d => [d.metric, ...(d.splits ?? []).map(s => s.metric)]));
  const best = new Map<string, { value: number; source: string; outlierReason: string | null }>();

  for (const drill of drills) {
    const dashDist = /^DASH_(\d+)YD$/.exec(drill.metric)?.[1];
    if (!dashDist || !drill.splits) continue;

    const gates = new Map<number, number>();
    for (const s of drill.splits) {
      const dist = /^DASH_(\d+)YD$/.exec(s.metric)?.[1];
      if (dist) gates.set(Number(dist), s.value);
    }
    if (!gates.has(Number(dashDist))) gates.set(Number(dashDist), drill.value);

    // [start gate, end gate, code]. Gate 20 -> 40 is a FLY20_TIME whose run-in starts from a standstill, not a
    // flying start; the derived FLY10s make the same compromise.
    const pairs: [number, number, string][] = [
      ...Object.entries(FLY10_YD_BY_START).map(([start, metric]): [number, number, string] => [Number(start), Number(start) + 10, metric]),
      [20, 40, MetricType.FLY20_TIME],
    ];
    const consider = (metric: string, value: number) => {
      const outlierReason = checkOutlier(metric, value);
      const cur = best.get(metric);
      const faster = cur && (metric === MetricType.TOP_SPEED_MPH ? value > cur.value : value < cur.value);
      // An in-range candidate beats an outlier; otherwise the faster one wins
      if (!cur || (!!cur.outlierReason === !!outlierReason ? faster : !outlierReason)) {
        best.set(metric, { value, source: drill.metric, outlierReason });
      }
    };
    for (const [start, end, metric] of pairs) {
      const t0 = gates.get(start);
      const t1 = gates.get(end);
      if (t0 === undefined || t1 === undefined || have.has(metric)) continue;
      const value = parseFloat((t1 - t0).toFixed(3));
      if (value > 0) consider(metric, value);
    }
    if (!have.has(MetricType.TOP_SPEED_MPH)) {
      const tens = [...gates]
        .filter(([start]) => start >= 10 && gates.has(start + 10))
        .map(([start, t0]) => parseFloat((gates.get(start + 10)! - t0).toFixed(3)))
        .filter(t => t > 0);
      // Each gap on its own, so one glitched gate (an outlier) never hides the row's in-range gaps
      for (const t of tens) consider(MetricType.TOP_SPEED_MPH, parseFloat((MPH_OVER_10_YD / t).toFixed(2)));
    }
  }

  return [...best].map(([metric, { value, source, outlierReason }]) => ({
    metric,
    value,
    units: metric === MetricType.TOP_SPEED_MPH ? 'mph' : 's',
    derivedFrom: `${source} splits`,
    runIndex: 0,
    ...(outlierReason ? { isOutlier: true, outlierReason } : {}),
  }));
}

export class DashrCsvParser implements DeviceImportParser {
  detectFormat(buffer: Buffer): boolean {
    const text = normalizeBuffer(buffer);
    const firstLine = text.split('\n')[0] || '';
    const headers = parseCsvLine(firstLine);

    return REQUIRED_COLUMNS.every(col =>
      headers.some(h => h === col)
    );
  }

  getSessionDates(buffer: Buffer): ParsedSessionData[] {
    const text = normalizeBuffer(buffer);
    const rows = parseRawCsv(text);

    // Group by date
    const dateGroups = new Map<string, { athletes: Set<string>; drillCount: number }>();

    for (const row of rows) {
      const date = extractDateFromTimestamp(row['Date'] || '');
      if (!date) continue;
      if (validateRow(row) !== null) continue;

      if (!dateGroups.has(date)) {
        dateGroups.set(date, { athletes: new Set(), drillCount: 0 });
      }
      const group = dateGroups.get(date)!;
      group.athletes.add(`${row['First Name']}|${row['Last Name']}`);
      group.drillCount++;
    }

    return Array.from(dateGroups.entries())
      .map(([date, group]) => ({
        sessionDate: date,
        sessionLabel: formatDateLabel(date),
        athleteCount: group.athletes.size,
        drillCount: group.drillCount,
      }))
      .sort((a, b) => b.sessionDate.localeCompare(a.sessionDate)); // newest first
  }

  parse(buffer: Buffer, sessionDate?: string): ParsedImportData {
    const text = normalizeBuffer(buffer);
    const allRows = parseRawCsv(text);
    const warnings: string[] = [];

    // Filter to selected session date if provided
    let rows = allRows;
    if (sessionDate) {
      rows = allRows.filter(row => {
        const date = extractDateFromTimestamp(row['Date'] || '');
        return date === sessionDate;
      });
      // Result rows only: a spreadsheet re-save can leave comma-only lines behind
      const unreadable = allRows.filter(
        row => validateRow(row) === null && !extractDateFromTimestamp(row['Date'] || ''),
      ).length;
      if (unreadable > 0) {
        warnings.push(`${unreadable} row(s) skipped: unreadable Date (expected M/D/YYYY with a 4-digit year)`);
      }
    }

    // Yard flies take their run-in from Start Distance; without the column none can be imported
    const hasStartDistanceColumn = allRows.length === 0 || 'Start Distance' in allRows[0];
    if (!hasStartDistanceColumn && rows.some(r => isYardFly10(r) || isYardTwoLegFly(r))) {
      warnings.push(
        'Start Distance column is missing from this file: 10- and 20-yard Flying rows cannot be assigned a run-in and were skipped',
      );
    }

    // Validate rows and collect warnings
    const validRows: DashrRow[] = [];
    for (const row of rows) {
      const error = validateRow(row);
      if (error) {
        const name = `${row['First Name'] || ''} ${row['Last Name'] || ''}`.trim();
        warnings.push(`Skipped row for ${name || 'unknown'}: ${error}`);
        continue;
      }
      validRows.push(row);
    }

    // Group by athlete
    const athleteMap = new Map<string, ParsedAthleteResult>();
    let badUnits505Rows = 0;

    for (const row of validRows) {
      const firstName = (row['First Name'] || '').trim();
      const lastName = (row['Last Name'] || '').trim();
      const key = `${firstName.toLowerCase()}|${lastName.toLowerCase()}`;

      if (!athleteMap.has(key)) {
        athleteMap.set(key, {
          firstName,
          lastName,
          middleName: (row['Middle Name'] || '').trim() || undefined,
          drills: [],
        });
      }

      if (isYardTwoLegFly(row)) {
        const run = flying20(row);
        if ('problem' in run) {
          // The file-level warning already covers a missing Start Distance column
          if (hasStartDistanceColumn) warnings.push(`Flying 20: ${run.problem} for ${firstName} ${lastName}`);
          continue;
        }
        if (run.warning) warnings.push(`Flying 20: ${run.warning} for ${firstName} ${lastName}`);
        const outlierReason = checkOutlier(MetricType.FLY20_TIME, run.value);
        const splits = run.splits.map(s => {
          const splitOutlier = checkOutlier(s.metric, s.value);
          return { ...s, ...(splitOutlier ? { isOutlier: true, outlierReason: splitOutlier } : {}) };
        });
        athleteMap.get(key)!.drills.push({
          metric: MetricType.FLY20_TIME,
          value: run.value,
          units: 's',
          ...(splits.length > 0 ? { splits } : {}),
          ...(outlierReason ? { isOutlier: true, outlierReason } : {}),
          runIndex: 0, // numbered below, once all runs of the metric are known
          runAt: extractRunAt(row['Date'] || ''),
        });
        continue;
      }

      const metric = mapDrillType(row);
      if (!metric && isYardFly10(row)) {
        // File-level warning already covers a missing Start Distance column
        if (hasStartDistanceColumn) {
          warnings.push(
            `Flying 10: missing/unsupported Start Distance "${(row['Start Distance'] || '').trim()}" for ${firstName} ${lastName}; expected ${SUPPORTED_STARTS_TEXT}`,
          );
        }
        continue;
      }
      if (metric && (row['Type'] || '').trim() === '505 Agility Test') {
        const rawUnits = (row['Units'] || '').trim();
        if (!['imperial', 'metric'].includes(rawUnits.toLowerCase())) {
          badUnits505Rows++;
        }
      }
      if (!metric) {
        warnings.push(`Unsupported drill type "${row['Type']}" for ${firstName} ${lastName}`);
        continue;
      }

      const finalTime = parseFloat_(row['Final Time'])!;
      const splits = extractSplits(row);
      const outlierReason = checkOutlier(metric, finalTime);

      // Map splits to known metric codes
      const mappedSplits = splits
        .filter(s => {
          // Only keep splits that map to known metrics
          const knownMetrics = Object.values(MetricType);
          return (knownMetrics as string[]).includes(s.metric);
        })
        .map(s => {
          const splitOutlier = checkOutlier(s.metric, s.value);
          return { ...s, ...(splitOutlier ? { isOutlier: true, outlierReason: splitOutlier } : {}) };
        });

      const drill: ParsedDrillResult = {
        metric,
        value: finalTime,
        units: 's',
        ...(mappedSplits.length > 0 ? { splits: mappedSplits } : {}),
        ...(outlierReason ? { isOutlier: true, outlierReason } : {}),
        runIndex: 0, // numbered below, once all runs of the metric are known
        runAt: extractRunAt(row['Date'] || ''),
      };

      athleteMap.get(key)!.drills.push(drill);
    }

    // Number every run within athlete + metric by its time (stable: equal times keep file order)
    for (const [, athlete] of athleteMap) {
      const byMetric = new Map<string, ParsedDrillResult[]>();
      for (const d of athlete.drills) {
        if (!byMetric.has(d.metric)) byMetric.set(d.metric, []);
        byMetric.get(d.metric)!.push(d);
      }
      for (const runs of byMetric.values()) {
        [...runs]
          .sort((a, b) => (a.runAt ?? '').localeCompare(b.runAt ?? ''))
          .forEach((d, i) => { d.runIndex = i; });
      }
    }

    // Derive FLY10_TIME / FLY10M_TIME from dash splits when no direct
    // measurement exists. Each unit system is evaluated independently:
    // an athlete with both yards dashes and a metric dash gets both derived.
    for (const [, athlete] of athleteMap) {
      athlete.drills.push(...deriveYardFly10sForAthlete(athlete.drills));
      const fly10M = deriveFly10MForAthlete(athlete.drills);
      if (fly10M) athlete.drills.push(fly10M);
    }

    const athletes = Array.from(athleteMap.values());

    // Compute sessions from allRows (already parsed) instead of re-parsing buffer
    const sessionDateGroups = new Map<string, { athletes: Set<string>; drillCount: number }>();
    for (const row of allRows) {
      const date = extractDateFromTimestamp(row['Date'] || '');
      if (!date) continue;
      if (validateRow(row) !== null) continue;
      if (!sessionDateGroups.has(date)) {
        sessionDateGroups.set(date, { athletes: new Set(), drillCount: 0 });
      }
      const group = sessionDateGroups.get(date)!;
      group.athletes.add(`${row['First Name']}|${row['Last Name']}`);
      group.drillCount++;
    }
    const sessions = Array.from(sessionDateGroups.entries())
      .map(([date, group]) => ({
        sessionDate: date,
        sessionLabel: formatDateLabel(date),
        athleteCount: group.athletes.size,
        drillCount: group.drillCount,
      }))
      .sort((a, b) => b.sessionDate.localeCompare(a.sessionDate));

    // Handle RSI column if present: one RSI per athlete, the highest of any row
    const bestRsi = new Map<string, number>();
    for (const row of validRows) {
      const rsi = parseFloat_(row['RSI']);
      if (rsi && rsi > 0) {
        const key = `${(row['First Name'] || '').trim().toLowerCase()}|${(row['Last Name'] || '').trim().toLowerCase()}`;
        if (athleteMap.has(key) && rsi > (bestRsi.get(key) ?? 0)) bestRsi.set(key, rsi);
      }
    }
    for (const [key, rsi] of bestRsi) {
      const outlierReason = checkOutlier(MetricType.RSI, rsi);
      athleteMap.get(key)!.drills.push({
        metric: MetricType.RSI,
        value: rsi,
        units: '',
        runIndex: 0,
        ...(outlierReason ? { isOutlier: true, outlierReason } : {}),
      });
    }

    if (badUnits505Rows > 0) {
      warnings.push(`${badUnits505Rows} 5-0-5 row(s) had missing/unrecognized Units; saved as yards (_YD)`);
    }

    return {
      source: 'dashr_csv',
      sessions,
      athletes,
      warnings,
    };
  }
}

/**
 * Format "YYYY-MM-DD" → "Dec 27, 2025"
 */
function formatDateLabel(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[month - 1]} ${day}, ${year}`;
}
