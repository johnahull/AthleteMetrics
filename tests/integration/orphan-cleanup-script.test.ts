/**
 * The orphan cleanup script counts rows that name a user who no longer exists and, only when asked, deletes the ones
 * that are data about that person. Every case runs in a transaction that is rolled back.
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  auditLogs, eventRegistrations, events, measurements, notificationPreferences, organizations, reports, reportSnapshots,
  sprintFvProfiles, users, waiverRecords, wellnessResponses,
} from '@shared/schema';
import { coppaAuditLog, parentalConsents } from '@shared/schema/tables/coppa';
import { cleanOrphans, userColumns } from '../../scripts/clean-orphan-rows';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const ROLLBACK = new Error('rollback');

/** One organization with a living athlete; foreign keys are off, so rows can name the missing user anywhere. */
async function sandbox(run: (tx: Tx, ids: { org: string; live: string; gone: string }) => Promise<void>) {
  await db.transaction(async (tx) => {
    const [org] = await tx.insert(organizations).values({ name: `orphans_${crypto.randomUUID()}` }).returning();
    const name = `orphans_${crypto.randomUUID()}`;
    const [live] = await tx.insert(users).values({
      username: name, emails: [`${name}@test.com`], password: 'x', firstName: 'L', lastName: 'V', fullName: 'L V',
    }).returning();
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await run(tx, { org: org.id, live: live.id, gone: crypto.randomUUID() });
    throw ROLLBACK;
  }).catch((error) => { if (error !== ROLLBACK) throw error; });
}

const wellness = (userId: string, organizationId: string) => ({
  organizationId, templateId: 't', userId, userFullName: 'x', submittedAt: new Date(), date: '2026-01-01', responses: {},
});
const measurement = (userId: string, submittedBy: string, organizationId: string) => ({
  userId, submittedBy, organizationId, date: '2026-01-01', age: 15, metric: 'VERTICAL_JUMP', value: '20', units: 'in',
});
const report = (organizationId: string, reportType: string, athleteId: string) => ({
  organizationId, reportType, name: 'r', config: { athleteId }, coachNotes: { general: 'n' }, coachingInsights: 'text',
});
const orphansOf = (rows: Awaited<ReturnType<typeof cleanOrphans>>, name: string) => rows.find((r) => r.name === name)?.orphans;

describe('orphan cleanup script', () => {
  it('has a rule for every column in the database that names a person', async () => {
    const listed = userColumns().map((c) => c.name);
    const rows = await db.execute(sql`
      SELECT c.relname || '.' || a.attname AS name
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND (a.attname ~ '(^|_)(user|athlete|player|author|actor)_id$' OR EXISTS (
          SELECT 1 FROM pg_constraint k WHERE k.contype = 'f' AND k.conrelid = c.oid AND k.confrelid = 'public.users'::regclass
            AND a.attnum = ANY(k.conkey)))`) as unknown as Array<{ name: string }>;
    expect([...rows].map((r) => r.name).filter((name) => !listed.includes(name))).toEqual([]);
  });

  it('keeps waivers, consents, audit trails, measurements and every row that only names who did something', () => {
    const deleted = userColumns().filter((c) => c.keep === undefined).map((c) => c.name);
    expect(deleted.filter((name) => /^(waiver_|parental_consents|coppa_|audit_logs|security_events|data_|measurements|invitations)/.test(name))).toEqual([]);
    expect(deleted.filter((name) => /_by$|author_id|actor_id/.test(name))).toEqual([]);
    expect(deleted).toEqual(expect.arrayContaining([
      'wellness_responses.user_id', 'event_registrations.user_id', 'sprint_fv_profiles.user_id', 'user_organizations.user_id',
    ]));
  });

  it('changes nothing by default', async () => {
    await sandbox(async (tx, { org, gone }) => {
      const before = orphansOf(await cleanOrphans(tx, false), 'wellness_responses.user_id')!;
      await tx.insert(wellnessResponses).values(wellness(gone, org));
      const rows = await cleanOrphans(tx, false);
      expect(orphansOf(rows, 'wellness_responses.user_id')).toBe(before + 1);
      expect(rows.every((r) => r.changed === 0)).toBe(true);
      expect(await tx.select().from(wellnessResponses).where(eq(wellnessResponses.userId, gone))).toHaveLength(1);
    });
  });

  it('deletes data about a missing person and leaves living people, placeholders and kept records alone', async () => {
    await sandbox(async (tx, { org, live, gone }) => {
      const [event] = await tx.insert(events).values({
        organizationId: org, name: 'e', eventCode: crypto.randomUUID().slice(0, 8), startDate: new Date(), endDate: new Date(),
      } as typeof events.$inferInsert).returning();
      const placeholder = 'magic-link-submission'; // what the public wellness form stores
      await tx.insert(wellnessResponses).values([wellness(gone, org), wellness(live, org), wellness(placeholder, org)]);
      await tx.insert(eventRegistrations).values([gone, live].map((userId) => ({ eventId: event.id, userId, userFullNameSnapshot: 'x' })));
      await tx.insert(sprintFvProfiles).values([[gone, live], [live, gone]].map(([userId, submittedBy]) => ({
        userId, submittedBy, date: '2026-01-01', bodyMassKg: '60', distanceUnit: 'yards', splitTimesJson: {} as never, sourceMeasurementIds: [],
      })));
      await tx.insert(notificationPreferences).values([{ userId: gone }, { userId: live }]);
      await tx.insert(measurements).values([measurement(gone, live, org), measurement(live, gone, org)]);
      await tx.insert(auditLogs).values({ userId: gone, action: 'user_updated' });
      await tx.insert(coppaAuditLog).values({ athleteUserId: gone, action: 'x', retainUntil: new Date() });
      await tx.insert(parentalConsents).values({ athleteUserId: gone, parentEmail: 'p@test.com', tokenHash: crypto.randomUUID(), expiresAt: new Date() });
      await tx.insert(waiverRecords).values({ athleteId: gone, organizationId: org, waiverVersion: 1, signedOn: '2026-01-01', signerName: '', copyLocation: '' });

      const rows = await cleanOrphans(tx, true);

      const left = async (table: any, column: any) =>
        (await tx.select({ id: column }).from(table).where(inArray(column, [gone, live, placeholder]))).map((r: any) => r.id).sort();
      expect(await left(wellnessResponses, wellnessResponses.userId)).toEqual([live, placeholder].sort());
      expect(await left(eventRegistrations, eventRegistrations.userId)).toEqual([live]);
      expect(await left(sprintFvProfiles, sprintFvProfiles.userId)).toEqual([live]); // also the one a missing coach entered
      expect(await left(notificationPreferences, notificationPreferences.userId)).toEqual([live]);
      expect(await left(measurements, measurements.userId)).toEqual([gone, live].sort());
      for (const [table, column] of [
        [auditLogs, auditLogs.userId], [coppaAuditLog, coppaAuditLog.athleteUserId],
        [parentalConsents, parentalConsents.athleteUserId], [waiverRecords, waiverRecords.athleteId],
      ]) expect(await left(table, column)).toEqual([gone]);

      expect(rows.find((r) => r.name === 'wellness_responses.user_id')).toMatchObject({ changed: expect.any(Number), placeholders: expect.any(Number) });
      expect(rows.filter((r) => r.keep !== undefined && r.changed > 0)).toEqual([]);
      expect((await cleanOrphans(tx, true)).filter((r) => r.changed > 0)).toEqual([]); // a second run finds nothing
    });
  });

  it('treats reports of a missing athlete as a privacy deletion does', async () => {
    await sandbox(async (tx, { org, live, gone }) => {
      const [evalGone, evalLive, individualGone, individualLive] = await tx.insert(reports).values([
        report(org, 'eval', gone), report(org, 'eval', live), report(org, 'individual', gone), report(org, 'individual', live),
      ]).returning();
      await tx.insert(reportSnapshots).values([individualGone, individualLive].map((r) => ({
        reportId: r.id, publicToken: crypto.randomUUID(), snapshotData: {}, expiresAt: new Date(),
      }) as typeof reportSnapshots.$inferInsert));

      await cleanOrphans(tx, true);

      const all = await tx.select().from(reports).where(eq(reports.organizationId, org));
      const find = (id: string) => all.find((r) => r.id === id);
      expect(find(evalGone.id)).toBeUndefined();
      expect(find(evalLive.id)).toMatchObject({ coachingInsights: 'text' });
      expect(find(individualGone.id)).toMatchObject({ coachNotes: null, resultNotes: null, coachingInsights: null });
      expect(find(individualLive.id)).toMatchObject({ coachingInsights: 'text' });
      const snapshots = await tx.select().from(reportSnapshots).where(inArray(reportSnapshots.reportId, all.map((r) => r.id)));
      expect(snapshots.map((s) => s.reportId)).toEqual([individualLive.id]);
    });
  });
});
