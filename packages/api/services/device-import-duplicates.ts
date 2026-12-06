/**
 * Duplicate rules of a device import commit (DeviceImportService.commitBatch), without database access.
 *
 * The unit is one run: (athlete, date, event, drill metric, runAt). The event is applied by the caller's pre-fetch.
 */
import { MetricType } from '@shared/schema/constants';

/** Earlier device rows of one run: every row id (drill row + splits) and the drill rows' values */
export interface EarlierRun {
  ids: string[];
  drillValues: number[];
  /**
   * A FLY10_TIME run without a runAt: the key of the FLY10_TIME_RI30 run inserted right after it in the same import
   * batch, the second leg of a #831 Flying 20
   */
  nextLegKey?: string;
}
export type EarlierRuns = Map<string, EarlierRun>;

export interface ExistingDeviceRow {
  id: string;
  userId: string;
  date: string;
  metric: string;
  value: string | number;
  calculationMetadata: unknown;
  notes: string | null;
  importBatchId?: string | null;
}

export interface DuplicateDrill {
  metric: string;
  value: number;
  runAt?: string;
  derivedFrom?: string;
  splits?: Array<{ metric?: string; value?: number }>;
}

/** insert: insert the run after deleting deleteIds (replace only). skip: count `skipped` rows and insert nothing. */
export type DuplicateDecision = { kind: 'insert'; deleteIds: string[] } | { kind: 'skip'; skipped: number };

// A yard fly's code comes from the row's Start Distance, so a re-import with a corrected Start Distance gives the
// same run another code: these codes match each other within one run time.
// Keep equal to FLY10_YD_BY_START in parsers/dashr-csv-parser.ts (a test checks it).
export const YARD_FLY10 = new Set<string>([
  MetricType.FLY10_TIME_RI5, MetricType.FLY10_TIME_RI10, MetricType.FLY10_TIME_RI15,
  MetricType.FLY10_TIME, MetricType.FLY10_TIME_RI30,
]);

// Codes of one yard fly run time: a 10 yd fly, or a Flying 20 (FLY20_TIME), which #831 stored as two 10 yd fly
// drill rows of the same runAt. A replace of the run deletes those rows.
const YARD_FLY_RUN = new Set<string>([...YARD_FLY10, MetricType.FLY20_TIME]);

// Run-time slot of derived rows (they have no runAt), apart from the legacy rows: a direct run without a runAt
// never matches a derived row
const DERIVED = 'derived';
// Run-time slot prefix of a direct run written since every run is kept (runIndex, runId) but without a runAt (an
// unpadded DashR date): one bucket per run, "...|run:<runId>", so a match selects that run only
const RUN_SLOT = 'run:';

// measurements.value is decimal(10,3)
const sameValue = (a: number, b: number) => Math.round(a * 1000) === Math.round(b * 1000);

/**
 * Earlier device rows per run "userId|date|drill metric|runAt". A drill row counts under its own metric,
 * a split row under its parent drill: calculationMetadata.parentMetric, or the notes for data imported before
 * that field existed. So a 20 yd import never matches the DASH_10YD / DASH_20YD splits of a 30 yd run.
 * Rows without a runAt (imported before every run was kept) share the legacy bucket "userId|date|drill metric|";
 * a new run without a runAt is looked up in that same bucket. Derived rows (calculationMetadata.derivedFrom, no runAt)
 * go to "userId|date|drill metric|derived", direct runs with a runIndex but no runAt to their own RUN_SLOT bucket.
 * drillValues holds the drill rows' values: the legacy rule and the one-value-per-day rule compare them.
 */
export function groupEarlierRuns(rows: ExistingDeviceRow[]): EarlierRuns {
  const earlierByRun: EarlierRuns = new Map();
  // Rows per athlete, date and import batch with their insert time, to find the second leg of a #831 Flying 20
  const inserts = new Map<string, Array<{ key: string; metric: string; drill: boolean; at: string }>>();
  for (const r of rows) {
    const meta = r.calculationMetadata as Record<string, any> | null;
    const parentMetric = meta?.parentMetric
      || r.notes?.match(/^Split from (\S+)/)?.[1];
    const runOnly = meta?.runIndex !== undefined && !!meta?.runId && !meta?.derivedFrom && !meta?.runAt;
    const slot = meta?.runAt ?? (meta?.derivedFrom ? DERIVED : runOnly ? RUN_SLOT + meta.runId : '');
    const key = `${r.userId}|${r.date}|${parentMetric ?? r.metric}|${slot}`;
    if (!earlierByRun.has(key)) earlierByRun.set(key, { ids: [], drillValues: [] });
    const bucket = earlierByRun.get(key)!;
    bucket.ids.push(r.id);
    if (!parentMetric) bucket.drillValues.push(Number(r.value));
    if (r.importBatchId && typeof meta?.calculatedAt === 'string') {
      const batchKey = `${r.userId}|${r.date}|${r.importBatchId}`;
      if (!inserts.has(batchKey)) inserts.set(batchKey, []);
      inserts.get(batchKey)!.push({ key: runOnly ? key : '', metric: r.metric, drill: !parentMetric, at: meta.calculatedAt });
    }
  }
  // #831 inserted the two legs of a Flying 20 back to back: a FLY10_TIME run followed by a FLY10_TIME_RI30 run with
  // nothing between them. Insert times that tie with a neighbour leave the order unknown, so those are not paired.
  for (const batch of inserts.values()) {
    batch.sort((a, b) => a.at.localeCompare(b.at));
    batch.forEach((first, i) => {
      const second = batch[i + 1];
      if (!first.key || !first.drill || first.metric !== MetricType.FLY10_TIME) return;
      if (!second?.key || !second.drill || second.metric !== MetricType.FLY10_TIME_RI30) return;
      const strictlyOrdered = (i === 0 || batch[i - 1].at < first.at) && first.at < second.at
        && (i + 2 >= batch.length || second.at < batch[i + 2].at);
      if (strictlyOrdered) earlierByRun.get(first.key)!.nextLegKey = second.key;
    });
  }
  return earlierByRun;
}

/**
 * Decide what to do with one new run. On a replace match it removes the matched keys from earlierByRun and adds
 * them to consumedKeys (run keys already replaced in this commit: a later run with the same key is inserted, not
 * matched again).
 */
export function decideDuplicate(args: {
  earlierByRun: EarlierRuns;
  consumedKeys: Set<string>;
  athleteId: string;
  date: string;
  drill: DuplicateDrill;
  strategy: 'skip' | 'replace';
  higherIsBetter: (code: string) => boolean;
}): DuplicateDecision {
  const { earlierByRun, consumedKeys, athleteId, date, drill, strategy } = args;
  const drillKey = `${athleteId}|${date}|${drill.metric}|`;
  // Runs without a runAt of a code whose drill row has `value`
  const runOnlyKeys = (metric: string, value: number) => [...earlierByRun.keys()].filter(k =>
    k.startsWith(`${athleteId}|${date}|${metric}|${RUN_SLOT}`) && earlierByRun.get(k)!.drillValues.some(v => sameValue(v, value)));
  // Earlier rows of this run time: its own code, or every yard fly code for a yard fly
  const candidateMetrics = YARD_FLY_RUN.has(drill.metric) ? [...YARD_FLY_RUN] : [drill.metric];
  const runKeys = !drill.runAt
    ? []
    : candidateMetrics.map(m => `${athleteId}|${date}|${m}|${drill.runAt}`).filter(k => earlierByRun.has(k));
  let matchedKeys: string[];
  const onePerDay = !!drill.derivedFrom || drill.metric === MetricType.RSI;
  if (drill.derivedFrom) {
    // A derived value is one per day computed from the session's runs: earlier derived rows of the code count, and
    // legacy rows imported before derived and direct could be told apart; never a direct run, even one without a
    // runAt such as #831's unpadded-date rows, which have their own RUN_SLOT buckets (a 40 yd replace must not delete
    // the day's Flying 20 runs)
    matchedKeys = [drillKey + DERIVED, drillKey].filter(k => earlierByRun.has(k));
  } else if (onePerDay) {
    // The RSI is one value per day: every earlier row of the code counts, whatever its runAt
    matchedKeys = [...earlierByRun.keys()].filter(k => k.startsWith(drillKey));
  } else if (drill.runAt && consumedKeys.has(drillKey + drill.runAt)) {
    matchedKeys = [];
  } else if (runKeys.length > 0) {
    matchedKeys = runKeys;
  } else {
    // No earlier row of this run time (or no runAt): a legacy group, or the first run without a runAt, is the same
    // session only when its drill row has the run's value; otherwise it is another session and is left alone
    const legacy = earlierByRun.get(drillKey);
    matchedKeys = [
      ...(legacy?.drillValues.some(v => sameValue(v, drill.value)) ? [drillKey] : []),
      ...runOnlyKeys(drill.metric, drill.value).slice(0, 1),
    ];
  }
  if (!onePerDay && drill.metric === MetricType.FLY20_TIME) {
    // #831 stored a Flying 20 as a FLY10_TIME and, right after it, a FLY10_TIME_RI30 drill row, often without a
    // runAt (unpadded DashR dates): such a pair is this run when both legs have the values of the run's splits
    const split = (m: string) => drill.splits?.find(s => s.metric === m)?.value;
    const first = split(MetricType.FLY10_TIME);
    const second = split(MetricType.FLY10_TIME_RI30);
    if (first !== undefined && second !== undefined) {
      for (const k1 of runOnlyKeys(MetricType.FLY10_TIME, first)) {
        const k2 = earlierByRun.get(k1)!.nextLegKey;
        if (k2 && earlierByRun.get(k2)?.drillValues.some(v => sameValue(v, second))) {
          matchedKeys.push(k1, k2);
          break;
        }
      }
    }
  }
  const earlier = matchedKeys.map(k => earlierByRun.get(k)!);
  // A skipped run is the drill row and every split
  const skip: DuplicateDecision = { kind: 'skip', skipped: 1 + (drill.splits?.length ?? 0) };

  if (earlier.length > 0) {
    if (onePerDay) {
      const higher = args.higherIsBetter(drill.metric);
      const better = (a: number, b: number) => (higher ? a > b : a < b);
      // drillValues holds drill rows only (a derived fly has no splits), so a split value never enters this comparison
      const earlierValues = earlier.flatMap(e => e.drillValues);
      // Skip: add the new value only when it beats every earlier one, delete nothing.
      // Replace: only a strictly better earlier value is kept; an equal one is replaced like any re-import
      const keepEarlier = strategy === 'skip'
        ? !earlierValues.every(v => better(drill.value, v))
        : earlierValues.some(v => better(v, drill.value));
      if (keepEarlier) return skip;
    } else if (strategy === 'skip') {
      return skip;
    }
    if (strategy === 'replace') {
      // Delete exactly the earlier rows of the matched run(s) (drill row + its splits, including splits
      // the new run no longer has), once: a later run with the same key finds it consumed and is inserted
      for (const k of matchedKeys) {
        earlierByRun.delete(k);
        consumedKeys.add(k);
      }
      return { kind: 'insert', deleteIds: earlier.flatMap(e => e.ids) };
    }
  }
  return { kind: 'insert', deleteIds: [] };
}
