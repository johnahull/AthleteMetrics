/**
 * measurements.age is derived from users.birth_date: every write that changes a birth date,
 * or moves a measurement to another athlete or date, must re-derive it.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';

import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { measurements, organizations, users } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { allowsUnlinkedAccounts } from '../helpers/unlinked-account';

const userIds: string[] = [];
const orgIds: string[] = [];

async function makeOrg() {
  const [org] = await db.insert(organizations).values({ name: `age-org-${randomUUID()}` }).returning();
  orgIds.push(org.id);
  return org.id;
}

async function makeUser(orgId: string, birthDate: string | null = null, isSiteAdmin = false) {
  const name = `age-${randomUUID()}`;
  const [u] = await db.insert(users).values({
    username: name, emails: [`${name}@test.com`], password: 'x',
    firstName: 'Age', lastName: 'Test', fullName: 'Age Test', birthDate, isSiteAdmin,
  }).returning();
  userIds.push(u.id);
  await storage.addUserToOrganization(u.id, orgId, 'athlete');
  return u.id;
}

/** Inserted directly so the stored age can be deliberately wrong. */
async function makeRow(userId: string, orgId: string, date = '2026-03-10', age = 99) {
  const [m] = await db.insert(measurements).values({
    userId, submittedBy: userId, organizationId: orgId, date, age, metric: 'FLY10_TIME', value: '1.2', units: 's',
  }).returning();
  return m.id;
}

const ageOf = async (id: string) => (await db.select().from(measurements).where(eq(measurements.id, id)))[0].age;

afterEach(async () => {
  await purgeTestRows({ userIds: userIds.splice(0), orgIds: orgIds.splice(0) });
});

describe.each(['updateUser', 'updateAthlete'] as const)('storage.%s birth date change', (method) => {
  it('re-derives ages on set, change and clear', async () => {
    const org = await makeOrg();
    const id = await makeUser(org);
    const m = await makeRow(id, org);

    await storage[method](id, { birthDate: '2011-08-11' });
    expect(await ageOf(m)).toBe(14);
    await storage[method](id, { birthDate: '2010-01-01' });
    expect(await ageOf(m)).toBe(16);
    await storage[method](id, { birthDate: null } as any);
    expect(await ageOf(m)).toBe(0);
  });

  it.each([
    ['2010-03-09', 16],
    ['2010-03-10', 16],
    ['2010-03-11', 15],
  ])('birth date %s around the measurement date gives %i', async (birthDate, expected) => {
    const org = await makeOrg();
    const id = await makeUser(org);
    const m = await makeRow(id, org);
    await storage[method](id, { birthDate });
    expect(await ageOf(m)).toBe(expected);
  });

  it('leaves other athletes and unrelated updates alone', async () => {
    const org = await makeOrg();
    const id = await makeUser(org, '2010-01-01');
    const other = await makeUser(org, '2010-01-01');
    const mine = await makeRow(id, org);
    const theirs = await makeRow(other, org);

    await storage[method](id, { school: 'Elsewhere' });
    expect(await ageOf(mine)).toBe(99);
    await storage[method](id, { birthDate: '2009-01-01' });
    expect(await ageOf(mine)).toBe(17);
    expect(await ageOf(theirs)).toBe(99);
  });
});

describe('measurements that move', () => {
  it('profile merge uses the target birth date', async () => {
    const org = await makeOrg();
    const admin = await makeUser(org, null, true);
    const src = await makeUser(org, '1975-01-01');
    const dst = await makeUser(org, '1985-08-11');
    const m = await makeRow(src, org, '2026-11-01', 51);

    const result = await new ProfileMergeService().mergeProfiles(org, src, dst, admin);
    expect(result.success).toBe(true);
    expect(await ageOf(m)).toBe(41);
  });

  it('profile merge into a target with no birth date keeps the known age', async () => {
    const org = await makeOrg();
    const admin = await makeUser(org, null, true);
    const src = await makeUser(org, '2011-08-11');
    const dst = await makeUser(org);
    const m = await makeRow(src, org, '2026-11-01', 15);

    await new ProfileMergeService().mergeProfiles(org, src, dst, admin);
    expect(await ageOf(m)).toBe(15);
  });

  it.skipIf(!allowsUnlinkedAccounts).each([
    ['2011-08-11', 15],
    [null, 14],
  ])('claiming an athlete record (requester born %s) gives %i', async (birthDate, expected) => {
    const org = await makeOrg();
    const admin = await makeUser(org, null, true);
    const existing = await makeUser(org, '2011-12-01');
    const requester = await makeUser(org, birthDate);
    await db.update(users).set({ password: null }).where(eq(users.id, existing));
    const m = await makeRow(existing, org, '2026-11-01', 51);

    await db.transaction((tx) => (storage as any).linkAthleteAccounts(requester, existing, org, admin, tx));
    expect(await ageOf(m)).toBe(expected);
  });

  it('storage.updateMeasurement date change re-derives the age', async () => {
    const org = await makeOrg();
    const id = await makeUser(org, '2010-06-01');
    const m = await makeRow(id, org, '2026-03-10', 15);

    await storage.updateMeasurement(m, { date: '2026-07-01' });
    expect(await ageOf(m)).toBe(16);
  });

  it('editing the measurement date re-derives the age', async () => {
    const org = await makeOrg();
    const id = await makeUser(org, '2010-06-01');
    const m = await makeRow(id, org, '2026-03-10', 15);

    const updated = await new MeasurementService().updateMeasurement(m, { date: '2026-07-01' }, undefined, 'coach');
    expect(updated.age).toBe(16);
    expect(await ageOf(m)).toBe(16);
  });
});
