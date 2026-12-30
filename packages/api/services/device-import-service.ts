/**
 * Device Import Service
 *
 * Orchestrates the parse → match → review → commit workflow for
 * device data imports (Dashr, OVR, etc.)
 */

import { measurementAge } from '../lib/measurement-age';
import { randomUUID } from 'crypto';
import { db } from '../db';
import {
  measurements,
  importBatches,
  users,
  userOrganizations,
  events,
  eventRegistrations,
  eventMetrics,
  siteMetrics,
  EVENT_DATA_ENTRY_REGISTRATION_STATUSES,
  type Measurement,
} from '@shared/schema';
import { eq, and, inArray, isNull, sql, desc, ne, or, gt, count } from 'drizzle-orm';
import { findBestAthleteMatch, type MatchingCriteria } from '../athlete-matching';
import { DashrCsvParser } from './parsers/dashr-csv-parser';
import { DerivedMetricCalculator } from './derived-metric-calculator';
import { MeasurementService } from './measurement-service';
import { groupEarlierRuns, decideDuplicate } from './device-import-duplicates';
import { MetricType } from '@shared/schema/constants';
import { DIRECT_IMPORT_SPLIT_FORMULA } from '@shared/device-import-formulas';
import type { DeviceImportParser, ParsedImportData, ParsedSessionData } from './parsers/types';

// Drizzle transaction type (same query interface as db)
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const PARSE_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

// Parser registry — add new parsers here
const PARSERS: Record<string, DeviceImportParser> = {
  dashr: new DashrCsvParser(),
};

export interface ParseResult {
  batchId: string;
  preview: NonNullable<typeof importBatches.$inferSelect.parsedPreview>;
  sessions: ParsedSessionData[];
  warnings: string[];
}

export interface CommitOptions {
  batchId: string;
  duplicateStrategy: 'skip' | 'replace';
  addMissingEventMetrics: boolean;
  athletes: Array<{
    csvName: string;
    matchedAthleteId?: string;
    included: boolean;
  }>;
  committedBy: string;
  organizationId: string;
  isSiteAdmin?: boolean; // Required for an event without an organization
}

export interface CommitResult {
  measurementsCreated: number;
  runsCreated: number; // Runs inserted (drill rows, not derived flies or RSI); measurementsCreated counts every row
  measurementsSkipped: number;
  measurementsReplaced: number;
  athletesImported: number;
  warnings?: string[];
}

export interface BatchSummary {
  id: string;
  source: string;
  fileName: string;
  status: string;
  sessionDate: string | null;
  eventNameSnapshot: string | null;
  measurementsCreated: number | null;
  runsImported: number | null; // Runs of the batch still stored; null when unknown (legacy batch) or none left
  athletesImported: number | null;
  createdAt: Date;
  committedAt: Date | null;
}

export class DeviceImportService {

  /**
   * Parse a device CSV and match athletes. Returns a preview for review.
   */
  async parseAndMatch(
    file: Buffer,
    fileName: string,
    source: string,
    organizationId: string,
    userId: string,
    eventId?: string,
    sessionDate?: string,
    isSiteAdmin = false,
  ): Promise<ParseResult> {
    const event = eventId ? await this.getScopedEvent(eventId, organizationId, isSiteAdmin) : undefined;

    // Resolve parser
    const parser = PARSERS[source];
    if (!parser) {
      throw new Error(`Unsupported import source: ${source}`);
    }

    if (!parser.detectFormat(file)) {
      throw new Error('File does not match expected format');
    }

    // Get session dates
    const sessions = parser.getSessionDates(file);
    if (sessions.length === 0) {
      throw new Error('No importable rows found. Each row needs a date (M/D/YYYY with a 4-digit year) and a valid result.');
    }
    if (sessionDate && !sessions.some(s => s.sessionDate === sessionDate)) {
      throw new Error('The selected session date is not in this file');
    }
    // A one-date file needs no choice. A several-date file stays unfiltered, and cannot be committed, until one is chosen
    const chosenDate = sessionDate ?? (sessions.length === 1 ? sessions[0].sessionDate : undefined);

    // Parse CSV
    const parsed = parser.parse(file, chosenDate);

    // Build candidate pool for matching
    let candidates: Array<{
      id: string;
      firstName: string | null;
      lastName: string | null;
      emails: string[] | null;
      birthYear: number | null;
      username: string | null;
    }>;
    const parseWarnings: string[] = [];
    if (eventId) {
      // Narrow to event registrations first
      candidates = await this.getEventRegistrationCandidates(eventId, organizationId);
      if (candidates.length === 0) {
        parseWarnings.push('No athletes registered for this event. Matching against all organization athletes.');
        candidates = await this.getOrgCandidates(organizationId);
      }
    } else {
      candidates = await this.getOrgCandidates(organizationId);
    }

    // Match each parsed athlete
    const previewAthletes = parsed.athletes.map(athlete => {
      const criteria: MatchingCriteria = {
        firstName: athlete.firstName,
        lastName: athlete.lastName,
      };

      const match = findBestAthleteMatch(criteria, candidates);

      return {
        csvName: `${athlete.firstName} ${athlete.lastName}`,
        firstName: athlete.firstName,
        lastName: athlete.lastName,
        matchedAthleteId: match.candidate?.id,
        matchType: match.type,
        matchConfidence: match.confidence,
        alternatives: match.alternatives?.slice(0, 3).map(a => ({
          id: a.id,
          firstName: a.firstName,
          lastName: a.lastName,
          score: a.matchScore,
        })),
        drills: athlete.drills.map(d => ({
          metric: d.metric,
          value: d.value,
          units: d.units,
          splits: d.splits?.map(s => ({ metric: s.metric, value: s.value, units: s.units })),
          isOutlier: d.isOutlier,
          outlierReason: d.outlierReason,
          derivedFrom: d.derivedFrom,
          runIndex: d.runIndex,
          runAt: d.runAt,
        })),
        included: match.type !== 'none',
      };
    });

    // Build summary
    const summary = {
      totalAthletes: previewAthletes.length,
      exactMatches: previewAthletes.filter(a => a.matchType === 'exact').length,
      fuzzyMatches: previewAthletes.filter(a => a.matchType === 'fuzzy').length,
      partialMatches: previewAthletes.filter(a => a.matchType === 'partial').length,
      unmatched: previewAthletes.filter(a => a.matchType === 'none').length,
      totalDrills: previewAthletes.reduce((sum, a) => sum + a.drills.length, 0),
      outlierCount: previewAthletes.reduce(
        (sum, a) => sum + a.drills.filter(d => d.isOutlier).length, 0
      ),
    };

    // Get event name for snapshot
    const eventNameSnapshot = event?.name ?? null;

    // Store in import_batches
    const expiresAt = new Date(Date.now() + PARSE_SESSION_TTL_MS);
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId,
        source: `${source}_csv`,
        fileName,
        sessionDate: chosenDate ?? null,
        eventId: eventId ?? null,
        eventNameSnapshot,
        parsedPreview: { athletes: previewAthletes, summary },
        status: 'pending',
        createdBy: userId,
        expiresAt,
      })
      .returning({ id: importBatches.id });

    // When a sessionDate filter is active, return only that session
    // so the client advances to "review" instead of looping back to "session-select"
    const filteredSessions = chosenDate
      ? sessions.filter(s => s.sessionDate === chosenDate)
      : sessions;

    return {
      batchId: batch.id,
      preview: { athletes: previewAthletes, summary },
      sessions: filteredSessions,
      warnings: [...parseWarnings, ...parsed.warnings],
    };
  }

  /**
   * Commit a previously parsed batch — create measurements.
   */
  async commitBatch(options: CommitOptions): Promise<CommitResult> {
    const { batchId, duplicateStrategy, addMissingEventMetrics, athletes, committedBy, organizationId } = options;

    // Load batch
    const [batch] = await db
      .select()
      .from(importBatches)
      .where(and(
        eq(importBatches.id, batchId),
        eq(importBatches.organizationId, organizationId),
      ));

    if (!batch) throw new Error('Import batch not found');
    if (batch.status !== 'pending') throw new Error(`Batch is ${batch.status}, not pending`);

    // Check TTL
    if (new Date() > batch.expiresAt) {
      await db.update(importBatches)
        .set({ status: 'expired' })
        .where(eq(importBatches.id, batchId));
      throw new Error('Import session has expired. Please re-upload the file.');
    }

    const preview = batch.parsedPreview;
    if (!preview) throw new Error('Batch has no parsed data');

    // Runtime shape check: parsedPreview is a JSONB column with only compile-time
    // typing (.$type). Validate before opening a transaction so a malformed blob
    // fails fast with a clear error instead of throwing mid-transaction.
    if (!Array.isArray(preview.athletes)) {
      throw new Error('Batch preview data is malformed (missing athletes array)');
    }

    // Measurements are dated by the run date from the file; the upload date is never a substitute
    const sessionDate = batch.sessionDate;
    if (!sessionDate) throw new Error('This import has no session date. Upload the file again.');

    // Check the linked event is in scope and not frozen
    if (batch.eventId) {
      const event = await this.getScopedEvent(batch.eventId, organizationId, options.isSiteAdmin ?? false);
      if (event.isFrozen) throw new Error('Cannot import to a frozen event');
    }

    // Build athlete override map from client selections
    const overrideMap = new Map<string, { matchedAthleteId?: string; included: boolean }>();
    for (const a of athletes) {
      overrideMap.set(a.csvName, { matchedAthleteId: a.matchedAthleteId, included: a.included });
    }

    // Pre-fetch all included athlete IDs (for bulk birth date + metric unit lookups)
    const allAthleteIds = new Set<string>();
    const allMetricCodes = new Set<string>();
    for (const previewAthlete of preview.athletes) {
      const override = overrideMap.get(previewAthlete.csvName);
      const included = override?.included ?? previewAthlete.included;
      if (!included) continue;
      const athleteId = override?.matchedAthleteId ?? previewAthlete.matchedAthleteId;
      if (athleteId) allAthleteIds.add(athleteId);
      for (const drill of previewAthlete.drills) {
        allMetricCodes.add(drill.metric);
        if (drill.splits) drill.splits.forEach(s => allMetricCodes.add(s.metric));
      }
    }

    // Security: validate all client-supplied athlete IDs belong to this organization.
    // This prevents a coach from assigning measurements to athletes from a different org
    // by supplying a foreign athleteId in the override map.
    if (allAthleteIds.size > 0) {
      const orgMembers = await db
        .select({ userId: userOrganizations.userId })
        .from(userOrganizations)
        .where(and(
          eq(userOrganizations.organizationId, organizationId),
          inArray(userOrganizations.userId, [...allAthleteIds]),
        ));
      const orgMemberIds = new Set(orgMembers.map(m => m.userId));
      for (const id of allAthleteIds) {
        if (!orgMemberIds.has(id)) {
          throw new Error(`Athlete ${id} does not belong to organization ${organizationId}`);
        }
      }
    }

    // Bulk-fetch birth dates and metric units before opening the transaction
    const [userRows, metricRows] = await Promise.all([
      allAthleteIds.size > 0
        ? db.select({ id: users.id, birthDate: users.birthDate }).from(users)
            .where(inArray(users.id, [...allAthleteIds]))
        : Promise.resolve([]),
      allMetricCodes.size > 0
        ? db.select({ code: siteMetrics.code, unit: siteMetrics.unit, metricType: siteMetrics.metricType }).from(siteMetrics)
            .where(inArray(siteMetrics.code, [...allMetricCodes]))
        : Promise.resolve([]),
    ]);

    const birthDateMap = new Map(userRows.map(u => [u.id, u.birthDate]));
    const unitMap = new Map(metricRows.map(m => [m.code, m.unit]));
    const higherIsBetter = (code: string) => metricRows.some(m => m.code === code && m.metricType === 'higher_is_better');

    const missingBirthDateAthletes = new Set<string>();

    // Helper: compute age from athlete birth date and measurement date string.
    // Returns 0 when birth date is unknown (schema requires non-null integer); the caller
    // tracks which athletes were affected so a warning can be surfaced to the user.
    const computeAge = (athleteId: string, dateStr: string): number => {
      const birthDate = birthDateMap.get(athleteId);
      if (!birthDate) {
        missingBirthDateAthletes.add(athleteId);
        return 0;
      }
      return measurementAge(birthDate, dateStr);
    };

    // The athlete's only team in this organization on the session date, as for a typed result; none or several: no
    // team. Read before the transaction: a change to the athlete's teams during the import is not seen.
    const measurementService = new MeasurementService();
    const teamFields = new Map<string, { teamId: string; teamNameSnapshot: string; season: string | null; teamContextAuto: true }>();
    // One at a time: a large file must not take every pool connection
    for (const athleteId of allAthleteIds) {
      const own = (await measurementService.getAthleteActiveTeamsAtDate(athleteId, new Date(sessionDate)))
        .filter((t) => t.organizationId === organizationId);
      if (own.length === 1) {
        const [{ teamId, teamName, season }] = own;
        teamFields.set(athleteId, { teamId, teamNameSnapshot: teamName, season, teamContextAuto: true });
      }
    }

    let created = 0;
    let runsCreated = 0;
    let skipped = 0;
    let replaced = 0;
    const importedAthleteIds = new Set<string>();
    // "userId|metric|date" triples: recalculating without a date only revisits days that already have a calculated
    // row, so a new day would never get its first one. Sources on other dates (closest / latest_before) are not
    // revisited, the same as on the typed, CSV and event-grid paths.
    const recalcPairs = new Set<string>();

    // Wrap all measurement operations in a single transaction so that either all succeed
    // or all are rolled back together. Individual measurement insert failures are caught
    // and counted as skipped (best-effort) rather than aborting the entire batch.
    // Measurements are inserted directly via tx (not via MeasurementService which uses its
    // own internal db.transaction and would be outside this transaction boundary).
    await db.transaction(async (tx) => {
      // Re-check TTL and status inside the transaction to close the race window
      // between the outer check and this point. Uses FOR UPDATE to lock the row
      // so no concurrent commit can proceed on the same batch.
      const [freshBatch] = await tx
        .select({ status: importBatches.status, expiresAt: importBatches.expiresAt })
        .from(importBatches)
        .where(eq(importBatches.id, batchId))
        .for('update');
      if (freshBatch?.status !== 'pending') {
        throw new Error(`Batch is ${freshBatch?.status ?? 'unknown'}, not pending`);
      }
      if (new Date() > new Date(freshBatch.expiresAt)) {
        await tx.update(importBatches)
          .set({ status: 'expired' })
          .where(eq(importBatches.id, batchId));
        throw new Error('Import session has expired. Please re-upload the file.');
      }

      // ── Pre-fetch existing device-imported measurements (eliminates N+1 queries) ──
      // Collect all (athleteId, date) pairs we'll process, then do ONE bulk query
      // for all existing device-imported measurements. Build in-memory Maps for
      // O(1) duplicate checking and orphan split detection in the loop below.
      const affectedAthleteIds = new Set<string>();
      const affectedDates = new Set<string>();
      for (const pa of preview.athletes) {
        const ov = overrideMap.get(pa.csvName);
        if (!(ov?.included ?? pa.included)) continue;
        const aid = ov?.matchedAthleteId ?? pa.matchedAthleteId;
        if (!aid) continue;
        affectedAthleteIds.add(aid);
        affectedDates.add(sessionDate);
      }

      // Single query: all device-imported measurements for affected athletes/dates
      const existingRows = affectedAthleteIds.size > 0
        ? await tx.select({
            id: measurements.id,
            userId: measurements.userId,
            metric: measurements.metric,
            value: measurements.value,
            date: measurements.date,
            calculationMetadata: measurements.calculationMetadata,
            notes: measurements.notes,
            importBatchId: measurements.importBatchId,
          })
          .from(measurements)
          .where(and(
            inArray(measurements.userId, [...affectedAthleteIds]),
            inArray(measurements.date, [...affectedDates]),
            // An athlete can be in several organizations: another one's rows are never a duplicate
            eq(measurements.organizationId, organizationId),
            batch.eventId
              ? eq(measurements.eventId, batch.eventId)
              : isNull(measurements.eventId),
            sql`${measurements.importSource} IS NOT NULL`,
          ))
        : [];

      // Earlier device rows per run; the duplicate rules live in device-import-duplicates.ts
      const earlierByRun = groupEarlierRuns(existingRows);
      const consumedKeys = new Set<string>();

      // Process each athlete
      for (const previewAthlete of preview.athletes) {
        const override = overrideMap.get(previewAthlete.csvName);
        const included = override?.included ?? previewAthlete.included;
        if (!included) continue;

        const athleteId = override?.matchedAthleteId ?? previewAthlete.matchedAthleteId;
        if (!athleteId) continue;

        importedAthleteIds.add(athleteId);

        for (const drill of previewAthlete.drills) {
          const date = sessionDate;
          // One id for the drill row and its split rows: derived metrics can pair splits within one run
          const runId = randomUUID();

          // Duplicates (pre-fetched above): only earlier device-imported rows count; manual entries are never
          // touched. The unit is one run: (athlete, date, event, drill metric, runAt).
          const decision = decideDuplicate({
            earlierByRun, consumedKeys, athleteId, date, drill, strategy: duplicateStrategy, higherIsBetter,
          });
          if (decision.kind === 'skip') {
            skipped += decision.skipped;
            continue;
          }
          if (decision.deleteIds.length > 0) {
            const deleted = await tx.delete(measurements)
              .where(and(
                inArray(measurements.id, decision.deleteIds),
                // Safety net: the ids come from the pre-fetch, so they never belong to this batch
                or(isNull(measurements.importBatchId), ne(measurements.importBatchId, batchId)),
              ))
              .returning({ id: measurements.id });
            replaced += deleted.length;
          }

          // Insert measurement directly via tx — stays inside this transaction.
          // No inner try/catch: any error here aborts the PostgreSQL transaction
          // (the tx enters an error state and all subsequent statements fail), so we
          // let it propagate and the outer db.transaction() will roll back atomically.
          await tx.insert(measurements).values({
            userId: athleteId,
            submittedBy: committedBy,
            metric: drill.metric,
            value: String(drill.value),
            date,
            age: computeAge(athleteId, date),
            units: (() => {
              const u = unitMap.get(drill.metric) ?? drill.units;
              if (!u) throw new Error(`No unit configured for metric ${drill.metric}`);
              return u;
            })(),
            eventId: batch.eventId ?? null,
            organizationId,
            importSource: batch.source,
            importBatchId: batchId,
            notes: `Imported from ${batch.fileName}`,
            isCalculated: false,
            isVerified: true, // Device imports committed by coach/admin are considered verified (same policy as manual coach entry)
            teamContextAuto: false,
            ...teamFields.get(athleteId),
            calculationMetadata: {
              formula: 'direct_import',
              runId,
              ...(drill.derivedFrom ? { derivedFrom: drill.derivedFrom } : {}),
              runIndex: drill.runIndex,
              runAt: drill.runAt,
              sourceValues: {},
              calculatedAt: new Date().toISOString(),
              triggeredBy: {
                event: 'bulk_import',
                userId: committedBy,
              },
            },
          });
          created++;
          if (!drill.derivedFrom && drill.metric !== MetricType.RSI) runsCreated++;
          recalcPairs.add(`${athleteId}|${drill.metric}|${date}`);

          // Also insert split measurements inside the same transaction
          if (drill.splits) {
            for (const split of drill.splits) {
              await tx.insert(measurements).values({
                userId: athleteId,
                submittedBy: committedBy,
                metric: split.metric,
                value: String(split.value),
                date,
                age: computeAge(athleteId, date),
                units: (() => {
                  const u = unitMap.get(split.metric) ?? split.units;
                  if (!u) throw new Error(`No unit configured for metric ${split.metric}`);
                  return u;
                })(),
                eventId: batch.eventId ?? null,
                organizationId,
                importSource: batch.source,
                importBatchId: batchId,
                notes: `Split from ${drill.metric} — imported from ${batch.fileName}`,
                isCalculated: false,
                isVerified: true, // Device imports committed by coach/admin are considered verified (same policy as manual coach entry)
                teamContextAuto: false,
                ...teamFields.get(athleteId),
                calculationMetadata: {
                  formula: DIRECT_IMPORT_SPLIT_FORMULA,
                  parentMetric: drill.metric,
                  runId,
                  runIndex: drill.runIndex,
                  runAt: drill.runAt,
                  sourceValues: {},
                  calculatedAt: new Date().toISOString(),
                  triggeredBy: {
                    event: 'bulk_import',
                    userId: committedBy,
                  },
                },
              });
              created++;
              recalcPairs.add(`${athleteId}|${split.metric}|${date}`);
            }
          }
        }
      }

      // Add missing event metrics inside the same transaction
      if (addMissingEventMetrics && batch.eventId) {
        await this.addMissingEventMetrics(batch.eventId, preview.athletes, tx);
      }

      // Update batch status within the same transaction
      await tx.update(importBatches)
        .set({
          status: 'completed',
          committedBy,
          committedAt: new Date(),
          measurementsCreated: created,
          measurementsSkipped: skipped,
          measurementsReplaced: replaced,
          athletesImported: importedAthleteIds.size,
          parsedPreview: null, // Clear preview data to save space
        })
        .where(eq(importBatches.id, batchId));
    });

    // Recalculate derived metrics per unique athlete/metric pair
    const calculator = new DerivedMetricCalculator(db);
    for (const pair of recalcPairs) {
      const [userId, metric, date] = pair.split('|');
      try {
        await calculator.recalculateForAthlete(userId, metric, date, {
          triggerContext: { event: 'bulk_import', userId: committedBy },
          // An organization's own derived metric is only created for the organization that triggered it
          organizationId,
        });
      } catch (err: any) {
        console.error(`Failed to recalculate derived metrics for ${userId}/${metric}:`, err.message);
      }
    }

    return {
      measurementsCreated: created,
      runsCreated,
      measurementsSkipped: skipped,
      measurementsReplaced: replaced,
      athletesImported: importedAthleteIds.size,
      ...(missingBirthDateAthletes.size > 0
        ? { warnings: [`${missingBirthDateAthletes.size} athlete(s) had no birth date on file; age was recorded as 0.`] }
        : {}),
    };
  }

  /**
   * Rollback a committed batch — delete all measurements and recalculate.
   */
  async rollbackBatch(batchId: string, userId: string, organizationId: string): Promise<void> {
    const [batch] = await db
      .select()
      .from(importBatches)
      .where(and(
        eq(importBatches.id, batchId),
        eq(importBatches.organizationId, organizationId),
      ));

    if (!batch) throw new Error('Import batch not found');
    if (batch.status !== 'completed') throw new Error('Can only rollback completed batches');

    // Step 1: Find all measurements from this batch
    const batchMeasurements = await db
      .select({
        id: measurements.id,
        userId: measurements.userId,
        metric: measurements.metric,
        date: measurements.date,
      })
      .from(measurements)
      .where(eq(measurements.importBatchId, batchId));

    // Collect unique userId/metric/date triples for recalculation
    const recalcPairs = new Set<string>();
    for (const m of batchMeasurements) {
      recalcPairs.add(`${m.userId}|${m.metric}|${m.date}`);
    }

    // Step 2: Bulk delete + status update in a single transaction.
    // Re-check status with FOR UPDATE to prevent concurrent rollbacks
    // (mirrors the commitBatch pattern for TOCTOU safety).
    await db.transaction(async (tx) => {
      const [freshBatch] = await tx
        .select({ status: importBatches.status })
        .from(importBatches)
        .where(eq(importBatches.id, batchId))
        .for('update');
      if (freshBatch?.status !== 'completed') {
        throw new Error(`Batch is ${freshBatch?.status ?? 'unknown'}, not completed`);
      }

      if (batchMeasurements.length > 0) {
        await tx.delete(measurements)
          .where(eq(measurements.importBatchId, batchId));
      }

      await tx.update(importBatches)
        .set({
          status: 'rolled_back',
          rolledBackBy: userId,
          rolledBackAt: new Date(),
        })
        .where(eq(importBatches.id, batchId));
    });

    // Step 3: Recalculate derived metrics
    const calculator = new DerivedMetricCalculator(db);
    for (const pair of recalcPairs) {
      const [athleteId, metric, date] = pair.split('|');
      try {
        await calculator.recalculateForAthlete(athleteId, metric, date, {
          triggerContext: { event: 'measurement_delete', userId },
          organizationId,
        });
      } catch (err: any) {
        console.error(`Failed to recalculate after rollback for ${athleteId}/${metric}:`, err.message);
      }
    }
  }

  /**
   * Get all import batches for an organization.
   *
   * Note: Expired pending batches are filtered out of results but not deleted.
   * Their parsedPreview JSONB blobs will accumulate over time. A periodic cleanup
   * job should run: DELETE FROM import_batches WHERE status='pending' AND expires_at < NOW()
   * The import_batches_expires_at_idx index supports this query efficiently.
   */
  async getBatches(organizationId: string): Promise<BatchSummary[]> {
    const batches = await db
      .select({
        id: importBatches.id,
        source: importBatches.source,
        fileName: importBatches.fileName,
        status: importBatches.status,
        sessionDate: importBatches.sessionDate,
        eventNameSnapshot: importBatches.eventNameSnapshot,
        measurementsCreated: importBatches.measurementsCreated,
        athletesImported: importBatches.athletesImported,
        createdAt: importBatches.createdAt,
        committedAt: importBatches.committedAt,
      })
      .from(importBatches)
      .where(and(
        eq(importBatches.organizationId, organizationId),
        // Exclude pending batches whose TTL has elapsed — they are unusable stale entries
        or(
          ne(importBatches.status, 'pending'),
          gt(importBatches.expiresAt, sql`NOW()`),
        ),
      ))
      .orderBy(desc(importBatches.createdAt))
      .limit(50);

    // Runs per batch: drill rows with runAt. Only device rows written since every run is kept have runAt
    // (derived flies, RSI and runs whose timestamp has no valid time never do); older batches cannot tell a derived fly from a run, so they get null.
    const runCounts = batches.length > 0
      ? await db
          .select({ batchId: measurements.importBatchId, runs: count() })
          .from(measurements)
          .where(and(
            inArray(measurements.importBatchId, batches.map(b => b.id)),
            sql`${measurements.calculationMetadata}->>'formula' = 'direct_import'`,
            sql`${measurements.calculationMetadata}->>'runAt' IS NOT NULL`,
          ))
          .groupBy(measurements.importBatchId)
      : [];
    const runsByBatch = new Map(runCounts.map(r => [r.batchId, r.runs]));

    return batches.map(b => ({ ...b, runsImported: runsByBatch.get(b.id) ?? null }));
  }

  /**
   * Get detail for a single batch
   */
  async getBatchDetail(batchId: string, organizationId: string) {
    const [batch] = await db
      .select()
      .from(importBatches)
      .where(and(
        eq(importBatches.id, batchId),
        eq(importBatches.organizationId, organizationId),
        // Exclude expired pending batches (same filter as getBatches)
        or(
          ne(importBatches.status, 'pending'),
          gt(importBatches.expiresAt, sql`NOW()`),
        ),
      ));

    return batch ?? null;
  }

  // ────────────────── Private helpers ──────────────────

  /**
   * The event an import may link to: one of this organization, or one without an organization for a site admin.
   * Anything else reads as not found.
   */
  private async getScopedEvent(eventId: string, organizationId: string, isSiteAdmin: boolean) {
    const [event] = await db
      .select({ name: events.name, organizationId: events.organizationId, isFrozen: events.isFrozen })
      .from(events)
      .where(eq(events.id, eventId));
    const allowed = event && (event.organizationId === null ? isSiteAdmin : event.organizationId === organizationId);
    if (!allowed) throw new Error('Event not found');
    return event;
  }

  /**
   * Get athletes registered for a specific event
   */
  private async getEventRegistrationCandidates(eventId: string, organizationId: string) {
    // Security: join through events to verify the event belongs to this organization.
    // Without this, a coach in Org A who knows an event ID from Org B could leak
    // athlete names from Org B's registrations.
    const registrations = await db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        emails: users.emails,
        birthYear: users.birthYear,
        username: users.username,
      })
      .from(eventRegistrations)
      .innerJoin(users, eq(eventRegistrations.userId, users.id))
      .innerJoin(events, eq(eventRegistrations.eventId, events.id))
      .where(and(
        eq(eventRegistrations.eventId, eventId),
        eq(events.organizationId, organizationId), // Verify event belongs to this org
        inArray(eventRegistrations.status, [...EVENT_DATA_ENTRY_REGISTRATION_STATUSES]),
      ));

    return registrations;
  }

  /**
   * Get all athletes in an organization
   */
  private async getOrgCandidates(organizationId: string) {
    const orgAthletes = await db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        emails: users.emails,
        birthYear: users.birthYear,
        username: users.username,
      })
      .from(userOrganizations)
      .innerJoin(users, eq(userOrganizations.userId, users.id))
      .where(and(
        eq(userOrganizations.organizationId, organizationId),
        eq(userOrganizations.role, 'athlete'),
      ));

    return orgAthletes;
  }

  /**
   * Add missing event metrics for metrics found in the import.
   * Accepts a transaction so additions are part of the same atomic commit as measurements.
   */
  private async addMissingEventMetrics(eventId: string, athletes: any[], tx: Tx) {
    // Collect all unique metric codes from the import
    const metricCodes = new Set<string>();
    for (const athlete of athletes) {
      for (const drill of athlete.drills) {
        metricCodes.add(drill.metric);
        if (drill.splits) {
          for (const split of drill.splits) {
            metricCodes.add(split.metric);
          }
        }
      }
    }

    if (metricCodes.size === 0) return;

    // Get existing event metrics and verify metric codes — both inside the transaction
    const [existingMetrics, validMetrics] = await Promise.all([
      tx.select({ metricCode: eventMetrics.metricCode })
        .from(eventMetrics)
        .where(eq(eventMetrics.eventId, eventId)),
      tx.select({ code: siteMetrics.code })
        .from(siteMetrics)
        .where(inArray(siteMetrics.code, [...metricCodes])),
    ]);

    const existingCodes = new Set(existingMetrics.map(m => m.metricCode));
    const validCodes = new Set(validMetrics.map(m => m.code));

    // Add missing valid metrics in one batch insert
    const toAdd = [...metricCodes].filter(code => !existingCodes.has(code) && validCodes.has(code));
    if (toAdd.length > 0) {
      await tx.insert(eventMetrics)
        .values(toAdd.map(code => ({ eventId, metricCode: code })))
        .onConflictDoNothing();
    }
  }
}
