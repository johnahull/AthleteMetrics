/**
 * Integration tests: an athlete's subscriptions and offers when two accounts become one (AM-FEAT-039, section 7).
 *
 * A profile merge and the merge script end the source account, so its rows move in every organization. A membership request
 * linked to an existing athlete joins the two in one organization only, and the rows of other organizations stay.
 *
 * Run: npm run test:run -- tests/integration/billing-merge.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { execFile } from 'child_process';
import path from 'path';
import { promisify } from 'util';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { auditLogs, billingOffers, billingSubscriptions, dataDeletionRequests, evaluationRequests, membershipRequests, sessionBookings, sessionHistory, trainingSessions, users } from '@shared/schema';
import { insertOffer, insertSubscription, NOW, offer, someoneWaits, sub, uid } from '../helpers/billing-fixtures';
import { sessionFixtures } from '../helpers/session-fixtures';

const cancelInStripe = vi.hoisted(() => vi.fn());
vi.mock('../../packages/api/services/athlete-billing-data', async (original) => ({
  ...(await original<typeof import('../../packages/api/services/athlete-billing-data')>()),
  cancelBillingInStripe: cancelInStripe,
}));

import { storage } from '../../packages/api/storage';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { lockStripeObjects } from '../../packages/api/services/athlete-billing-data';

const ROOT = path.resolve(__dirname, '../..');
const fx = sessionFixtures('bmrg_', () => { throw new Error('no app in this file'); });
type User = Awaited<ReturnType<typeof fx.mkUser>>;
let org: string;
let otherOrg: string;
let admin: User;

const mkSession = async () =>
  (await db.insert(trainingSessions).values({
    organizationId: org, name: 'Acceleration', levels: ['high_school'], locationId: await fx.mkLocation(org),
    sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', spots: 6, bookingMode: 'open',
  } as any).returning())[0];

const mkRequest = async (athlete: User) =>
  (await db.insert(evaluationRequests).values({
    organizationId: org, sessionId: (await mkSession()).id, athleteId: athlete.id, status: 'awaiting_consent', confirmedAt: NOW, holdUntil: NOW, parentFirstName: 'Pat', parentLastName: 'Lee',
    contactEmail: `bmrg_${uid()}@example.com`, contactPhone: '555-0100', athleteFirstName: 'Test', athleteLastName: 'Kid', birthDate: '2016-03-01', sport: 'Soccer', injuryAnswer: 'no',
    confirmTokenHash: `HASH-${uid()}`,
  } as any).returning())[0];

/** The two that lock the user row and later change it, and once took the requests in between */
const DELETIONS: Array<[string, (id: string) => Promise<unknown>]> = [
  ['deleteUser', (id) => storage.deleteUser(id)],
  ['processDeletion', async (id) => {
    const [request] = await db.insert(dataDeletionRequests).values({ athleteUserId: id, requestedByEmail: 'parent@example.com', status: 'pending' }).returning();
    const result = await new CoppaDeletionService().processDeletion(request.id, admin.id);
    if (!result.success) throw new Error(result.error);
  }],
];

interface MergePath {
  name: string;
  everyOrganization: boolean;
  /** The account that goes away, and the one that stays */
  mkPair: (extra?: Record<string, unknown>) => Promise<{ source: User; target: User }>;
  merge: (source: User, target: User) => Promise<unknown>;
}
const mergeProfiles: MergePath = {
  name: 'mergeProfiles',
  everyOrganization: true,
  mkPair: async (extra) => ({ source: await fx.mkUser('src', { [org]: 'athlete' }, extra), target: await fx.mkUser('dst', { [org]: 'athlete' }) }),
  merge: (source, target) => new ProfileMergeService().mergeProfiles(org, source.id, target.id, admin.id),
};
const approveRequest: MergePath = {
  name: 'approveMembershipRequest',
  everyOrganization: false,
  mkPair: async (extra) => ({ source: await fx.mkUser('src', { [org]: 'athlete' }, extra), target: await fx.mkUser('dst') }),
  merge: async (source, target) => {
    const [{ id }] = await db.insert(membershipRequests).values({ userId: target.id, organizationId: org }).returning();
    return storage.approveMembershipRequest(id, admin.id, source.id);
  },
};
const PATHS = [mergeProfiles, approveRequest];

beforeAll(async () => {
  org = await fx.mkOrg('org');
  otherOrg = await fx.mkOrg('other');
  admin = await fx.mkUser('admin', { [org]: 'org_admin' });
});
beforeEach(() => { cancelInStripe.mockReset().mockResolvedValue(undefined); });
afterAll(async () => {
  await db.delete(billingSubscriptions).where(inArray(billingSubscriptions.organizationId, fx.orgIds));
  await db.delete(billingOffers).where(inArray(billingOffers.organizationId, fx.orgIds));
  await fx.purge();
});

describe.each(PATHS)('$name', ({ everyOrganization, mkPair, merge }) => {
  it('moves what the athlete has and what they pay, and of other organizations only when the account ends', async () => {
    const { source, target } = await mkPair();
    const child = await fx.mkUser('child', { [org]: 'athlete' });
    const live = await insertSubscription({ organizationId: org, athleteId: source.id });
    const over = await insertSubscription({ organizationId: org, athleteId: source.id, status: 'canceled' });
    const paid = await insertSubscription({ organizationId: org, athleteId: child.id, payerUserId: source.id });
    const kept = await insertSubscription({ organizationId: org, athleteId: target.id });
    const theirs = await insertSubscription({ organizationId: org, athleteId: child.id });
    const offers = [
      await insertOffer({ organizationId: org, athleteId: source.id, checkoutSessionId: `cs_${uid()}` }),
      await insertOffer({ organizationId: org, athleteId: source.id, kind: 'one_time' }),
      await insertOffer({ organizationId: org, athleteId: source.id, status: 'completed' }),
      await insertOffer({ organizationId: org, athleteId: source.id, status: 'withdrawn', checkoutSessionId: `cs_${uid()}` }),
    ];
    const elsewhere = [
      await insertSubscription({ organizationId: otherOrg, athleteId: source.id }),
      await insertSubscription({ organizationId: otherOrg, athleteId: child.id, payerUserId: source.id }),
    ];
    const elsewhereOffer = await insertOffer({ organizationId: otherOrg, athleteId: source.id });

    await merge(source, target);

    for (const row of [live, over]) expect(await sub(row.id)).toEqual({ ...row, athleteId: target.id, updatedAt: expect.any(Date) });
    expect(await sub(paid.id)).toEqual({ ...paid, payerUserId: target.id, updatedAt: expect.any(Date) });
    for (const row of offers) expect(await offer(row.id)).toEqual({ ...row, athleteId: target.id, updatedAt: expect.any(Date) });
    for (const row of [kept, theirs]) expect(await sub(row.id)).toEqual(row);
    const after = everyOrganization ? target.id : source.id;
    expect(await sub(elsewhere[0].id)).toMatchObject({ athleteId: after, status: 'active', cancelRequestedAt: null });
    expect(await sub(elsewhere[1].id)).toMatchObject({ athleteId: child.id, payerUserId: after });
    expect(await offer(elsewhereOffer.id)).toMatchObject({ athleteId: after, status: 'open' });
    expect(cancelInStripe).toHaveBeenCalledExactlyOnceWith({ subscriptionIds: [], checkoutSessionIds: [] });
  });

  it("closes the source's open plan offer when the target has one, then moves it, and expires its page after the commit", async () => {
    const { source, target } = await mkPair();
    const page = `cs_${uid()}`;
    const keeps = await insertOffer({ organizationId: org, athleteId: target.id, checkoutSessionId: `cs_${uid()}` });
    const closes = await insertOffer({ organizationId: org, athleteId: source.id, checkoutSessionId: page });
    const once = [await insertOffer({ organizationId: org, athleteId: target.id, kind: 'one_time' }), await insertOffer({ organizationId: org, athleteId: source.id, kind: 'one_time' })];
    // The target has no plan offer in the other organization
    const elsewhere = await insertOffer({ organizationId: otherOrg, athleteId: source.id, checkoutSessionId: `cs_${uid()}` });

    let committed = false;
    cancelInStripe.mockImplementation(async () => { committed = (await offer(closes.id)).athleteId === target.id; }); // on another connection
    await merge(source, target);

    expect(await offer(keeps.id)).toEqual(keeps);
    // Not marked for cancelling: a payment that was just made still belongs to the athlete
    expect(await offer(closes.id)).toMatchObject({ athleteId: target.id, status: 'withdrawn', withdrawnBy: admin.id, checkoutSessionId: page, cancelRequestedAt: null, recipientEmail: closes.recipientEmail });
    for (const { id } of once) expect(await offer(id)).toMatchObject({ athleteId: target.id, status: 'open' });
    expect(await offer(elsewhere.id)).toMatchObject({ status: 'open' });
    expect(cancelInStripe).toHaveBeenCalledExactlyOnceWith({ subscriptionIds: [], checkoutSessionIds: [page] });
    expect(committed).toBe(true);
  });

  // billing_offers_one_open_plan_uniq is about open staff offers of a plan only
  it("keeps the source's open plan offer beside a one-time offer and a website offer of the target", async () => {
    const { source, target } = await mkPair();
    for (const over of [{ kind: 'one_time' }, { source: 'website' }] as const) await insertOffer({ organizationId: org, athleteId: target.id, ...over });
    const stays = await insertOffer({ organizationId: org, athleteId: source.id });
    await merge(source, target);
    expect(await offer(stays.id)).toMatchObject({ athleteId: target.id, status: 'open' });
  });
  it("keeps the source's open website offer beside a plan offer of the target", async () => {
    const { source, target } = await mkPair();
    await insertOffer({ organizationId: org, athleteId: target.id });
    const stays = await insertOffer({ organizationId: org, athleteId: source.id, source: 'website' });
    await merge(source, target);
    expect(await offer(stays.id)).toMatchObject({ athleteId: target.id, status: 'open' });
  });

  it('sees a match and an offer that commit between the billing lock and the user lock', async () => {
    const { source, target } = await mkPair();
    const unmatched = await insertSubscription({ organizationId: org });
    let late!: Awaited<ReturnType<typeof insertOffer>>;
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('no key update');
      done = merge(source, target);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      await tx.update(billingSubscriptions).set({ athleteId: source.id, matchedBy: admin.id }).where(eq(billingSubscriptions.id, unmatched.id));
      [late] = await tx.insert(billingOffers).values({ organizationId: org, kind: 'subscription', source: 'staff', athleteId: source.id, stripePriceId: 'price_1', expiresAt: NOW }).returning();
    });
    await done;
    expect(await sub(unmatched.id)).toMatchObject({ athleteId: target.id });
    expect(await offer(late.id)).toMatchObject({ athleteId: target.id, status: 'open' });
  });

  it('sees a subscription that the sync of such a late offer is still saving', async () => {
    const { source, target } = await mkPair();
    let releaseUser!: () => void;
    const userHeld = new Promise<void>((resolve) => { releaseUser = resolve; });
    let locked!: () => void;
    const userLocked = new Promise<void>((resolve) => { locked = resolve; });
    const holder = db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('no key update');
      locked();
      await userHeld;
    });
    await userLocked;
    const done = merge(source, target);
    done.catch(() => {}); // awaited below
    await someoneWaits();
    const late = await insertOffer({ organizationId: org, athleteId: source.id, checkoutSessionId: `cs_${uid()}` });
    const stripeSubscriptionId = `sub_${uid()}`;
    await db.transaction(async (tx) => {
      await tx.select({ id: billingOffers.id }).from(billingOffers).where(eq(billingOffers.id, late.id)).for('update');
      releaseUser();
      await holder;
      await someoneWaits(); // now for the offer
      await tx.insert(billingSubscriptions).values({
        organizationId: org, athleteId: source.id, offerId: late.id, stripeSubscriptionId, stripeCustomerId: 'cus_1', stripePriceId: 'price_1', stripeProductId: 'prod_1',
        planName: 'Plan', currency: 'usd', interval: 'month', intervalCount: 1, status: 'active', startedAt: NOW, source: 'checkout', syncedAt: NOW,
      });
    });
    await done;
    expect((await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.stripeSubscriptionId, stripeSubscriptionId)))[0]).toMatchObject({ athleteId: target.id });
  });

  it.each(['source', 'target'] as const)('waits for a sync of the %s before it locks a user row, so the two cannot deadlock', async (side) => {
    const pair = await mkPair();
    const held = (await insertSubscription({ organizationId: org, athleteId: pair[side].id })).stripeSubscriptionId;
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await lockStripeObjects(tx, [held]);
      done = merge(pair.source, pair.target);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      // Fails at once if the merge holds one
      await tx.select({ id: users.id }).from(users).where(inArray(users.id, [pair.source.id, pair.target.id])).for('update', { noWait: true });
    });
    await done;
  });

  it('waits for a coach who answers an evaluation request or cancels its session before it locks more, so they cannot deadlock', async () => {
    const { source, target } = await mkPair();
    const asked = await mkRequest(source);
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // The session, then the request, then the athlete, as everywhere. noWait fails at once if the merge holds the row.
      await tx.select({ id: trainingSessions.id }).from(trainingSessions).where(eq(trainingSessions.id, asked.sessionId)).for('no key update');
      done = merge(source, target);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      await tx.select({ id: evaluationRequests.id }).from(evaluationRequests).where(eq(evaluationRequests.id, asked.id)).for('update', { noWait: true });
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('share', { noWait: true });
    });
    await done;
    expect((await db.select().from(evaluationRequests).where(eq(evaluationRequests.id, asked.id)))[0]).toMatchObject({ athleteId: target.id });
  });

  it.each(DELETIONS)('does not deadlock with %s of the source, which came first', async (_name, remove) => {
    const { source, target } = await mkPair();
    await mkRequest(source);
    let results!: Promise<PromiseSettledResult<unknown>[]>;
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('no key update');
      const removed = remove(source.id);
      removed.catch(() => {}); // settled below
      await someoneWaits();
      results = Promise.allSettled([removed, merge(source, target)]);
      await someoneWaits(2);
    });
    const [removed, merged] = await results;
    expect(removed).toMatchObject({ status: 'fulfilled' });
    const error = merged.status === 'rejected' ? merged.reason : undefined;
    expect(error?.cause?.code ?? error?.code).not.toBe('40P01');
  });

  it('waits for a check-in in progress, also when the source signs in with Google', async () => {
    const { source, target } = await mkPair({ googleId: `google_${uid()}` }); // unique, so clearing it needs the full lock on the row
    const session = await mkSession();
    const [booking] = await db.insert(sessionBookings).values({ organizationId: org, sessionId: session.id, athleteId: source.id, bookedBy: admin.id } as any).returning();
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // The statements of setCheckIn, in its order
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('key share');
      done = merge(source, target);
      done.catch(() => {}); // awaited below
      await Promise.race([someoneWaits(), done.catch(() => {})]);
      const [{ athleteId }] = await tx.update(sessionBookings).set({ checkedInAt: NOW, checkedInBy: admin.id }).where(eq(sessionBookings.id, booking.id)).returning();
      await tx.insert(sessionHistory).values({ organizationId: org, entityType: 'booking', entityId: booking.id, athleteId, sessionId: session.id, action: 'checked_in', actorId: admin.id, actorType: 'coach' } as any);
    });
    await done;
    expect((await db.select().from(sessionBookings).where(eq(sessionBookings.id, booking.id)))[0]).toMatchObject({ athleteId: target.id, checkedInAt: NOW });
    expect(await db.select().from(sessionHistory).where(eq(sessionHistory.athleteId, source.id))).toEqual([]);
  });

  it('nothing moves and nothing is expired when the merge rolls back', async () => {
    const { source, target } = await mkPair();
    const kept = await insertSubscription({ organizationId: org, athleteId: source.id });
    const offers = [await insertOffer({ organizationId: org, athleteId: source.id, checkoutSessionId: `cs_${uid()}` }), await insertOffer({ organizationId: org, athleteId: target.id })];
    const fail = sql.raw(`bmrg_fail_${uid()}`);
    // A late step of both paths updates the source's user row
    await db.execute(sql`CREATE FUNCTION ${fail}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'bmrg'; END $$`);
    await db.execute(sql`CREATE TRIGGER ${fail} BEFORE UPDATE ON users FOR EACH ROW WHEN (OLD.id = ${sql.raw(`'${source.id}'`)}) EXECUTE FUNCTION ${fail}()`);
    try {
      await expect(merge(source, target)).rejects.toThrow();
    } finally {
      await db.execute(sql`DROP FUNCTION ${fail}() CASCADE`);
    }
    expect(await sub(kept.id)).toEqual(kept);
    for (const row of offers) expect(await offer(row.id)).toEqual(row);
    expect(cancelInStripe).not.toHaveBeenCalled();
  });
});

describe('mergeProfiles', () => {
  it('counts the billing rows in the audit log, and does not show them to the admin, who may not know the other organization', async () => {
    const { source, target } = await mergeProfiles.mkPair();
    const child = await fx.mkUser('child', { [org]: 'athlete' });
    await insertSubscription({ organizationId: org, athleteId: source.id });
    await insertSubscription({ organizationId: otherOrg, athleteId: child.id, payerUserId: source.id });
    await insertOffer({ organizationId: org, athleteId: target.id });
    await insertOffer({ organizationId: org, athleteId: source.id });
    await insertOffer({ organizationId: org, athleteId: source.id, kind: 'one_time' });
    const { summary } = await mergeProfiles.merge(source, target) as { summary: object };
    const [row] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, target.id), eq(auditLogs.action, 'profile_merge')));
    expect(JSON.parse(row.details!).summary).toEqual({ ...summary, billingSubscriptionsTransferred: 1, billingPayerSubscriptionsTransferred: 1, billingOffersTransferred: 2 });
    expect(Object.keys(summary).join()).not.toMatch(/billing/i);
  });
});

describe('approveMembershipRequest', () => {
  it('locks both users in ID order, like a profile merge, so the two cannot deadlock', async () => {
    // The requester has the higher ID: locking them first is the wrong order
    let pair = await approveRequest.mkPair();
    while (pair.source.id > pair.target.id) pair = await approveRequest.mkPair();
    const { source, target } = pair;
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('no key update');
      done = approveRequest.merge(source, target);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      await tx.select({ id: users.id }).from(users).where(eq(users.id, target.id)).for('no key update', { noWait: true }); // fails at once if the approval holds it
    });
    await done;
  });

  it('touches no billing row without a linked athlete', async () => {
    const requester = await fx.mkUser('alone');
    const own = await insertSubscription({ organizationId: org, athleteId: requester.id });
    const [{ id }] = await db.insert(membershipRequests).values({ userId: requester.id, organizationId: org }).returning();
    await storage.approveMembershipRequest(id, admin.id);
    expect(await sub(own.id)).toEqual(own);
  });
});

describe('scripts/merge-duplicate-users.ts', () => {
  const run = (args: string[], url = process.env.DATABASE_URL!) =>
    promisify(execFile)('npx', ['tsx', 'scripts/merge-duplicate-users.ts', ...args], { cwd: ROOT, env: { ...process.env, NODE_ENV: 'development', DATABASE_URL: url } });
  const address = (name = 'same') => `bmrg_${name}_${uid()}@example.com`;
  /** The script keeps the one with a sign-in provider */
  const mkPair = async () => {
    const email = address();
    const target = await fx.mkUser('dst', { [org]: 'athlete' }, { emails: [email], googleId: `google_${uid()}` });
    return { email, target, source: await fx.mkUser('src', { [org]: 'athlete' }, { emails: [email] }) };
  };

  it('moves the billing rows in every organization and closes a second open plan offer', async () => {
    const { email, source, target } = await mkPair();
    const moves = [await insertSubscription({ organizationId: org, athleteId: source.id }), await insertSubscription({ organizationId: otherOrg, athleteId: source.id })];
    const keeps = await insertOffer({ organizationId: org, athleteId: target.id });
    const closes = await insertOffer({ organizationId: org, athleteId: source.id, checkoutSessionId: `cs_${uid()}` });

    // The API's client asks for SSL unless the address is local, also when it is written like this
    const { stdout } = await run(['--email', email], process.env.DATABASE_URL!.replace('localhost', '127.0.0.1'));

    expect(stdout).toContain('Users merged: 1');
    expect((await db.select().from(users).where(eq(users.id, source.id)))[0].deletedAt).toEqual(expect.any(Date));
    for (const row of moves) expect(await sub(row.id)).toMatchObject({ athleteId: target.id });
    expect(await offer(keeps.id)).toEqual(keeps);
    expect(await offer(closes.id)).toMatchObject({ athleteId: target.id, status: 'withdrawn' });
  }, 30_000);

  it('waits for a sync, then for a match in progress, and moves what the match wrote', async () => {
    const { email, source, target } = await mkPair();
    const synced = await insertSubscription({ organizationId: org, athleteId: source.id });
    const unmatched = await insertSubscription({ organizationId: org });
    let releaseSync!: () => void;
    const syncEnds = new Promise<void>((resolve) => { releaseSync = resolve; });
    let locked!: () => void;
    const syncLocked = new Promise<void>((resolve) => { locked = resolve; });
    const sync = db.transaction(async (tx) => {
      await lockStripeObjects(tx, [synced.stripeSubscriptionId]);
      locked();
      await syncEnds;
    });
    await syncLocked;
    const done = run(['--email', email]);
    done.catch(() => {}); // awaited below
    try {
      await someoneWaits(1, 20_000); // the script starts slowly
      await db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('no key update', { noWait: true }); // fails at once if the script holds it
        releaseSync();
        await sync;
        await someoneWaits(); // now for the user
        // Only the lock on the user can make it wait here: nothing has moved yet
        expect(await tx.select({ id: billingSubscriptions.id }).from(billingSubscriptions).where(eq(billingSubscriptions.id, synced.id)).for('update', { skipLocked: true })).toHaveLength(1);
        await tx.update(billingSubscriptions).set({ athleteId: source.id, matchedBy: admin.id }).where(eq(billingSubscriptions.id, unmatched.id));
      });
    } finally {
      releaseSync();
    }
    await done;
    for (const row of [synced, unmatched]) expect(await sub(row.id)).toMatchObject({ athleteId: target.id });
  }, 40_000);

  it('takes the session and request locks before the user, as the profile merge does', async () => {
    const { email, source } = await mkPair();
    const asked = await mkRequest(source);
    let done!: ReturnType<typeof run>;
    await db.transaction(async (tx) => {
      // A coach answering the request holds the session and then asks for the athlete
      await tx.select({ id: trainingSessions.id }).from(trainingSessions).where(eq(trainingSessions.id, asked.sessionId)).for('no key update');
      done = run(['--email', email]);
      done.catch(() => {}); // awaited below
      await someoneWaits(1, 20_000); // the script starts slowly
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('no key update', { noWait: true }); // fails at once if the script holds it
    });
    expect((await done).stdout).toContain('Users merged: 1');
  }, 40_000);

  it('moves nothing to an account that was merged away earlier in the same run', async () => {
    // Sorted by address: b goes into a, and is then the one to keep for the second address
    const [first, second] = [address('1'), address('2')];
    const a = await fx.mkUser('a', { [org]: 'athlete' }, { emails: [first], googleId: `google_${uid()}` });
    const b = await fx.mkUser('b', { [org]: 'athlete' }, { emails: [first, second], lastLoginAt: NOW });
    const c = await fx.mkUser('c', { [org]: 'athlete' }, { emails: [second] });
    const live = await insertSubscription({ organizationId: org, athleteId: c.id });
    // Without --email the script merges every duplicate it sees: this schema shows it only these three
    const schema = `bmrg_${uid()}`;
    const only = sql.raw(schema);
    await db.execute(sql`CREATE SCHEMA ${only}`);
    try {
      await db.execute(sql`CREATE VIEW ${only}.users AS SELECT * FROM public.users WHERE id IN (${sql.raw([a, b, c].map(({ id }) => `'${id}'`).join())})`);
      const url = new URL(process.env.DATABASE_URL!);
      url.searchParams.set('search_path', `${schema},public`);
      const { stdout } = await run([], url.href);
      expect(stdout).toContain('Emails processed: 2');
      expect(stdout).toContain('Users merged: 1');
    } finally {
      await db.execute(sql`DROP SCHEMA ${only} CASCADE`);
    }
    expect((await db.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, b.id)))[0].deletedAt).toEqual(expect.any(Date));
    expect(await sub(live.id)).toEqual(live);
    expect((await db.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, c.id)))[0].deletedAt).toBeNull();
  }, 30_000);
});
