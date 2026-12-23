/**
 * The repair script removes the athlete memberships that accepting a parent invitation used to create (AM-FEAT-038),
 * and only those: it changes nothing by default and lists what it leaves alone and why.
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import { readFileSync } from 'fs';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  users, sessions, organizations, userOrganizations, teams, userTeams, measurements, invitations, auditLogs, goals,
} from '@shared/schema';
import { parentAthleteLinks } from '@shared/schema/tables/coppa';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { findForeignAddressLinks, findParentMemberships, removeParentMemberships } from '../../scripts/repair-parent-memberships';

const PREFIX = 'parentrepair_';
const id = () => crypto.randomBytes(5).toString('hex');

describe('parent membership repair script', () => {
  let orgId: string;
  let childId: string;
  const userIds: string[] = [];

  async function makeUser(extra: Partial<typeof users.$inferInsert> = {}) {
    const name = `${PREFIX}${id()}`;
    const [user] = await db.insert(users).values({
      username: name, emails: [`${name}@test.com`], password: 'x', firstName: 'P', lastName: 'Q', fullName: 'P Q',
      birthDate: '1985-01-01', ...extra,
    }).returning();
    userIds.push(user.id);
    return user;
  }

  /** An account as the old acceptance left it: link, athlete membership and used invitation, all at the same moment. */
  async function invitedParent(opts: {
    user?: Partial<typeof users.$inferInsert>; role?: string; memberSince?: Date; link?: boolean; invitation?: boolean;
  } = {}) {
    const user = await makeUser(opts.user);
    const acceptedAt = new Date('2026-11-01T10:00:00.500Z');
    if (opts.invitation !== false) {
      await db.insert(invitations).values({
        email: user.emails[0], organizationId: orgId, role: 'parent', playerId: childId, token: id(), isUsed: true,
        status: 'accepted', acceptedAt, acceptedBy: user.id, expiresAt: acceptedAt,
      });
    }
    if (opts.link !== false) {
      await db.insert(parentAthleteLinks).values({
        parentEmail: user.emails[0], parentUserId: user.id, athleteUserId: childId, organizationId: orgId,
      });
    }
    await db.insert(userOrganizations).values({
      userId: user.id, organizationId: orgId, role: opts.role ?? 'athlete',
      createdAt: opts.memberSince ?? new Date('2026-11-01T10:00:00.000Z'),
    });
    return user;
  }

  const entry = async (userId: string) => (await findParentMemberships()).filter((m) => m.userId === userId);
  const memberships = (userId: string) => db.select().from(userOrganizations).where(eq(userOrganizations.userId, userId));

  beforeAll(async () => {
    const [org] = await db.insert(organizations).values({ name: `${PREFIX}${id()}` }).returning();
    orgId = org.id;
    childId = (await makeUser({ birthDate: '2011-01-01' })).id;
    await db.insert(userOrganizations).values({ userId: childId, organizationId: orgId, role: 'athlete' });
  });

  afterAll(async () => {
    await db.delete(parentAthleteLinks).where(eq(parentAthleteLinks.organizationId, orgId));
    await db.delete(goals).where(inArray(goals.userId, userIds));
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgId] });
  });

  it('removes the membership of an invited parent, signs them out, logs it, and leaves the link and the child alone', async () => {
    const parent = await invitedParent();
    const sid = `${PREFIX}${id()}`;
    await db.insert(sessions).values({ sid, sess: { cookie: {}, user: { id: parent.id } }, expire: new Date(Date.now() + 3600_000) });

    const found = await entry(parent.id);
    expect(found).toMatchObject([{ organizationId: orgId, skip: [] }]);
    expect(JSON.stringify(found)).not.toContain('@test.com');
    // Listing changed nothing
    expect(await memberships(parent.id)).toHaveLength(1);

    expect(await removeParentMemberships(found)).toBe(1);

    expect(await memberships(parent.id)).toHaveLength(0);
    expect(await db.select().from(sessions).where(eq(sessions.sid, sid))).toHaveLength(0);
    const [log, ...others] = await db.select().from(auditLogs).where(eq(auditLogs.userId, parent.id));
    expect(others).toEqual([]);
    expect(JSON.parse(log.details!)).toMatchObject({ source: 'repair-parent-memberships', organizationId: orgId });
    // Production only accepts the actions of the audit_logs_action_valid constraint, which test databases do not have
    expect(readFileSync('migrations/0196_add_api_tokens.sql', 'utf8')).toContain(`'${log.action}'`);
    expect(await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.parentUserId, parent.id)))
      .toMatchObject([{ isActive: true }]);
    expect(await memberships(childId)).toHaveLength(1);
    expect(await entry(parent.id)).toEqual([]);
    expect(await entry(childId)).toEqual([]);
  });

  it.each<[string, Parameters<typeof invitedParent>[0], RegExp]>([
    ['a coach membership', { role: 'coach' }, /role is coach/],
    ['a membership older than the acceptance', { memberSince: new Date('2026-10-01T10:00:00Z') }, /not created by/],
    ['a membership created after the acceptance', { memberSince: new Date('2026-11-02T10:00:00Z') }, /not created by/],
    ['a linked parent who was never invited as one', { invitation: false }, /not created by/],
    ['an account with no active link', { link: false }, /no active link/],
    ['an account whose birth date shows a minor', { user: { birthDate: '2012-01-01' } }, /minor/],
    ['an account with no birth date', { user: { birthDate: null } }, /birth date is unknown/],
    ['an account with an athlete profile', { user: { sports: ['SOCCER'] } }, /athlete profile/],
  ])('skips %s, and says why', async (_label, opts, reason) => {
    const user = await invitedParent(opts);
    const found = await entry(user.id);
    expect(found).toHaveLength(1);
    expect(found[0].skip.join('; ')).toMatch(reason);
    expect(await removeParentMemberships(found)).toBe(0);
    expect(await memberships(user.id)).toHaveLength(1);
  });

  it('skips an account with athlete data, including data that appears after the listing', async () => {
    const measured = await invitedParent();
    await db.insert(measurements).values({
      userId: measured.id, submittedBy: measured.id, date: '2026-11-05', metric: 'FLY10_TIME', value: '1.200', units: 's', age: 41,
    } as typeof measurements.$inferInsert);
    expect((await entry(measured.id))[0].skip.join()).toContain('measurements.user_id');

    const onTeam = await invitedParent();
    const [team] = await db.insert(teams).values({ name: `${PREFIX}${id()}`, organizationId: orgId, level: 'Club' }).returning();
    await db.insert(userTeams).values({ userId: onTeam.id, teamId: team.id });
    expect((await entry(onTeam.id))[0].skip.join()).toContain('user_teams.user_id');

    const later = await invitedParent();
    const listed = await entry(later.id);
    expect(listed[0].skip).toEqual([]);
    await db.insert(userTeams).values({ userId: later.id, teamId: team.id });
    expect(await removeParentMemberships(listed)).toBe(0);
    expect(await memberships(later.id)).toHaveLength(1);
  });

  it('lists verified accounts holding a link for an address that is not theirs, without changing them', async () => {
    const moved = await makeUser({ isEmailVerified: true });
    const own = await makeUser({ isEmailVerified: true });
    const unverified = await makeUser({ isEmailVerified: false });
    const linkFor = async (parentUserId: string, parentEmail: string) => (await db.insert(parentAthleteLinks).values({
      parentEmail, parentUserId, athleteUserId: childId, organizationId: orgId,
    }).returning())[0].id;
    const suspect = await linkFor(moved.id, `${PREFIX}${id()}@test.com`);
    await linkFor(own.id, own.emails[0].toUpperCase());
    await linkFor(unverified.id, `${PREFIX}${id()}@test.com`);

    const found = (await findForeignAddressLinks()).filter((l) => userIds.includes(l.userId));
    expect(found).toEqual([{ linkId: suspect, userId: moved.id, athleteId: childId, isActive: true }]);
    const [after] = await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.id, suspect));
    expect(after.parentUserId).toBe(moved.id);
  });
});
