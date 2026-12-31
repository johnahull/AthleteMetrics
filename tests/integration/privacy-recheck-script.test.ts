/** The script that looks for data which privacy deletions completed by older versions left behind. */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import { eq, inArray, like, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { PRIVACY_DELETED_PASSWORD } from '../../packages/api/services/athlete-identity-data';
import {
  auditLogs, coppaAuditLog, dataDeletionRequests, evaluationRefundChecks, globalAthletes, measurements, parentalConsents, sprintFvProfiles, users, waiverSubmissions,
} from '@shared/schema';
import { testFixtures, uid } from '../helpers/fixtures';
import { recheckRequest } from '../../scripts/recheck-past-privacy-deletions';

const fx = testFixtures('recheck_', () => { throw new Error('no requests here'); });
const requestIds: string[] = [];
let org: string;
let coach: any;

/** An account as an older deletion left it: emptied, but with the two fields it did not clear */
const scrubbed = (tag: string, extra: object = {}) => fx.mkUser(tag, {}, {
  firstName: '[Deleted]', lastName: '[Deleted]', fullName: '[Deleted]', birthDate: null, emails: [], password: PRIVACY_DELETED_PASSWORD, isActive: false, deletedAt: new Date('2026-06-01'), ...extra,
});
const completed = async (athleteUserId: string | null) => {
  const [row] = await db.insert(dataDeletionRequests).values({ athleteUserId, requestedByEmail: 'p@example.com', status: 'completed', processedAt: new Date('2026-06-01') }).returning();
  requestIds.push(row.id);
  return row;
};
const mergedInto = (source: any, target: any, details = JSON.stringify({ sourceUserId: source.id, targetUserId: target.id })) =>
  db.insert(auditLogs).values({ userId: coach.id, action: 'profile_merge', resourceType: 'user', resourceId: source.id, details });
const measure = (userId: string) =>
  db.insert(measurements).values({ userId, submittedBy: coach.id, date: '2026-05-01', age: 11, metric: 'VERTICAL_JUMP', value: '20', units: 'in', organizationId: org });
const profile = (userId: string) => db.insert(sprintFvProfiles).values({
  userId, submittedBy: coach.id, organizationId: org, date: '2026-05-01', bodyMassKg: '40', distanceUnit: 'yards', splitTimesJson: {} as any, sourceMeasurementIds: [],
});
const state = async (...people: any[]) => {
  const ids = people.map((p) => p.id);
  return {
    users: await db.select().from(users).where(inArray(users.id, ids)).orderBy(users.id),
    measurements: await db.select().from(measurements).where(inArray(measurements.userId, ids)),
    profiles: await db.select().from(sprintFvProfiles).where(inArray(sprintFvProfiles.userId, ids)),
    audit: await db.select().from(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, ids)),
    consents: await db.select().from(parentalConsents).where(inArray(parentalConsents.athleteUserId, ids)),
    waivers: await db.select().from(waiverSubmissions).where(inArray(waiverSubmissions.athleteUserId, ids)),
  };
};

beforeAll(async () => {
  org = await fx.mkOrg('org');
  coach = await fx.mkUser('coach', { [org]: 'coach' });
});
afterAll(async () => {
  for (const id of fx.userIds) await db.delete(auditLogs).where(like(auditLogs.details, `%${id}%`));
  await db.delete(dataDeletionRequests).where(inArray(dataDeletionRequests.id, requestIds));
  await db.delete(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, fx.userIds));
  await db.delete(sprintFvProfiles).where(inArray(sprintFvProfiles.userId, fx.userIds));
  await db.delete(waiverSubmissions).where(inArray(waiverSubmissions.athleteUserId, fx.userIds));
  await db.delete(globalAthletes).where(inArray(globalAthletes.createdBy, fx.userIds));
  await fx.purge();
});

describe('recheck of past privacy deletions', () => {
  it.each([false, true])('reports the surviving account of a merged one and changes nothing (apply: %s)', async (apply) => {
    const [source, target] = [await scrubbed('source'), await fx.mkUser('target', { [org]: 'athlete' })];
    await mergedInto(source, target);
    await measure(target.id);
    await profile(source.id);
    const request = await completed(source.id);
    const before = await state(source, target);

    const result = await recheckRequest(request, apply);

    expect(result).toMatchObject({ surviving: [target.id], changed: false });
    expect(result.accountIds).toEqual([source.id, target.id].sort());
    expect(result.left).toEqual(expect.arrayContaining(['measurements (1)', 'sprint_fv_profiles (1)', 'organization_memberships (1)']));
    expect(await state(source, target)).toEqual(before);
  });

  it('deletes what is left of an emptied account only with apply, keeps consents and waivers, and then finds nothing', async () => {
    const gone = await scrubbed('gone', { gender: 'Female', graduationYear: 2033 });
    await profile(gone.id);
    await db.insert(globalAthletes).values({ canonicalFirstName: 'A', canonicalLastName: 'B', canonicalFullName: 'A B', verifiedEmails: [], createdBy: gone.id });
    await db.insert(parentalConsents).values({ athleteUserId: gone.id, parentEmail: 'p@example.com', tokenHash: randomUUID(), status: 'revoked', expiresAt: new Date() });
    await db.insert(waiverSubmissions).values({ submissionId: randomUUID(), athleteUserId: gone.id, rawPayload: {} });
    const request = await completed(gone.id);
    const before = await state(gone);
    const left = ['sprint_fv_profiles (1)', 'global_athlete_identities_cleared (1)', 'gender or graduation year (1)'];

    expect(await recheckRequest(request, false)).toMatchObject({ surviving: [], left, changed: false });
    expect(await state(gone)).toEqual(before);

    expect(await recheckRequest(request, true)).toMatchObject({ surviving: [], left, changed: true });
    const after = await state(gone);
    expect(after).toMatchObject({ profiles: [], consents: before.consents, waivers: before.waivers, users: [{ gender: null, graduationYear: null, deletedAt: before.users[0].deletedAt }] });
    expect(after.audit).toHaveLength(1);
    expect(JSON.parse(after.audit[0].details!)).toMatchObject({ requestId: request.id });

    expect(await recheckRequest(request, true)).toMatchObject({ left: [], changed: false });
    expect(await state(gone)).toEqual(after);
  });

  it('keeps a refund note with the address of the family, which can be about a sibling', async () => {
    const gone = await scrubbed('refund');
    const address = `refund_${uid()}@example.com`;
    await db.insert(parentalConsents).values({ athleteUserId: gone.id, parentEmail: address, tokenHash: randomUUID(), status: 'revoked', confirmedAt: new Date(), expiresAt: new Date() });
    await db.insert(evaluationRefundChecks).values({ organizationId: org, contactEmail: address, payment: 'paid', markedAt: new Date() });
    await profile(gone.id);
    expect(await recheckRequest(await completed(gone.id), true)).toMatchObject({ left: ['sprint_fv_profiles (1)'], changed: true });
    expect(await db.select().from(evaluationRefundChecks).where(eq(evaluationRefundChecks.contactEmail, address))).toHaveLength(1);
  });

  it('reports a consent that is still open on an emptied account, and ends it with apply', async () => {
    const gone = await scrubbed('open');
    await db.insert(parentalConsents).values((['pending', 'confirmed', 'revoked'] as const).map((status) => (
      { athleteUserId: gone.id, parentEmail: 'p@example.com', tokenHash: randomUUID(), status, expiresAt: new Date() })));
    const request = await completed(gone.id);
    expect(await recheckRequest(request, false)).toMatchObject({ left: ['open parental consents (2)'], changed: false });
    expect(await recheckRequest(request, true)).toMatchObject({ left: ['open parental consents (2)'], changed: true });
    expect((await state(gone)).consents.map((c) => c.status)).toEqual(['revoked', 'revoked', 'revoked']);
    expect(await recheckRequest(request, true)).toMatchObject({ left: [], changed: false });
  });

  it('leaves it to a person when the accounts cannot be told or may be two people', async () => {
    const [unreadable, joined, staff] = [await scrubbed('unreadable'), await scrubbed('joined'), await fx.mkUser('staff', { [org]: 'coach' })];
    await mergedInto(unreadable, coach, `{"sourceUserId":"${unreadable.id}"`);
    await mergedInto(joined, staff);
    for (const [athlete, problem] of [[unreadable, 'cannot be read'], [joined, 'staff'], [null, 'permanently deleted']] as const) {
      const result = await recheckRequest(await completed(athlete?.id ?? null), true);
      expect(result.problem).toContain(problem);
      expect(result).toMatchObject({ left: [], changed: false });
    }
    expect((await state(staff)).users[0].isActive).toBe(true);
  });
});

describe('command line', () => {
  const url = new URL(process.env.DATABASE_URL!);
  const cli = (...args: string[]) => spawnSync('npx', ['tsx', 'scripts/recheck-past-privacy-deletions.ts', ...args], { encoding: 'utf8' });

  it('is a dry run by default, and prints ids and counts but no personal data', async () => {
    const [source, target] = [await scrubbed('clisource'), await fx.mkUser(`clitarget${uid()}`, { [org]: 'athlete' })];
    await mergedInto(source, target);
    const request = await completed(source.id);
    const before = await state(source, target);
    const { status, stdout, stderr } = cli();
    expect(status, stderr).toBe(0);
    expect(stdout).toContain(`Database ${url.host}${url.pathname}`);
    expect(stdout).toContain(request.id);
    expect(stdout).toContain(target.id);
    expect(stdout).toContain('Dry run: nothing changed');
    for (const secret of [target.fullName, target.emails[0], 'p@example.com', url.password].filter(Boolean)) expect(stdout + stderr).not.toContain(secret);
    expect(await state(source, target)).toEqual(before);
  }, 60_000);

  it('goes on after a request that fails, and then exits with 1', async () => {
    const [broken, fine] = [await scrubbed('broken'), await scrubbed('fine')];
    for (const person of [broken, fine]) await profile(person.id);
    const [first, second] = [await completed(broken.id), await completed(fine.id)];
    await db.update(dataDeletionRequests).set({ processedAt: new Date('2020-01-01') }).where(eq(dataDeletionRequests.id, first.id));
    await db.execute(sql.raw(`CREATE FUNCTION recheck_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'personal text'; END $$`));
    await db.execute(sql.raw(`CREATE TRIGGER recheck_fail BEFORE DELETE ON sprint_fv_profiles FOR EACH ROW WHEN (OLD.user_id = '${broken.id}') EXECUTE FUNCTION recheck_fail()`));
    try {
      const { status, stdout, stderr } = cli();
      expect(status).toBe(1);
      expect(stdout).toContain(`Request ${second.id}`);
      expect(stdout + stderr).toContain(`Request ${first.id} failed: P0001`);
      expect(stdout + stderr).not.toContain('personal text');
      expect(stdout).toContain('Checked ');
    } finally {
      await db.execute(sql.raw('DROP FUNCTION recheck_fail() CASCADE'));
    }
  }, 60_000);

  // The name alone is not enough: every hosted database can be called the same
  it.each(['--apply', '--apply=', '--apply=some_other_database', `--apply=${url.pathname.slice(1)}`, `--apply=other.example.com:1${url.pathname}`, '--force'])('refuses %s', (arg) => {
    const { status, stdout, stderr } = cli(arg);
    expect(status).toBe(1);
    expect(stderr).toContain('--apply');
    expect(stdout).not.toContain('Request ');
  }, 60_000);
});
