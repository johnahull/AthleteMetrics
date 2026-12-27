/**
 * Integration tests: what a deletion does to an athlete's subscriptions and offers (AM-FEAT-039, section 7).
 *
 * All four deletion paths take the billing locks first, lock the user row, read the billing rows again and mark what must
 * be cancelled in Stripe. The rows stay without the athlete; a deleted athlete must never leave a hidden charge behind.
 *
 * Run: npm run test:run -- tests/integration/billing-deletion.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  auditLogs, billingCustomers, billingOffers, billingSubscriptions, dataDeletionRequests, evaluationRequests, parentalConsents, sessionBookings, sessionHistory, trainingSessions, users,
} from '@shared/schema';
import { insertOffer, insertSubscription, NOW, offer, someoneWaits, sub, uid } from '../helpers/billing-fixtures';
import { sessionFixtures } from '../helpers/session-fixtures';

const cancelInStripe = vi.hoisted(() => vi.fn());
vi.mock('../../packages/api/services/athlete-billing-data', async (original) => ({
  ...(await original<typeof import('../../packages/api/services/athlete-billing-data')>()),
  cancelBillingInStripe: cancelInStripe,
}));

import { storage } from '../../packages/api/storage';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { CoppaExportService } from '../../packages/api/services/coppa-export-service';
import { coppaService } from '../../packages/api/services/coppa-service';
import { completeRequest } from '../../packages/api/services/evaluation-approval-service';
import { closeOffers, lockAthleteBilling, lockStripeObjects } from '../../packages/api/services/athlete-billing-data';

const fx = sessionFixtures('bdel_', () => { throw new Error('no app in this file'); });
const TERMS = { plan: 'Plan', agreementVersion: '2027-01-01' };
let org: string;
let otherOrg: string;
let admin: any;

const mkSub = (athleteId: string | null, over: Partial<typeof billingSubscriptions.$inferInsert> = {}) => insertSubscription({ organizationId: org, athleteId, acceptedTerms: TERMS, ...over });
const mkOffer = (athleteId: string, over: Partial<typeof billingOffers.$inferInsert> = {}) => insertOffer({ organizationId: org, athleteId, acceptedTerms: TERMS, createdBy: admin.id, ...over });

const PATHS: Array<[string, (id: string) => Promise<unknown>]> = [
  ['deleteUser', (id) => storage.deleteUser(id, admin.id)],
  ['deleteAthlete', (id) => storage.deleteAthlete(id, undefined, admin.id)],
  ['hardDeleteUser', (id) => storage.hardDeleteUser(id, admin.id)],
  ['processDeletion', async (id) => {
    const [request] = await db.insert(dataDeletionRequests).values({ athleteUserId: id, requestedByEmail: 'parent@example.com', status: 'pending' }).returning();
    const result = await new CoppaDeletionService().processDeletion(request.id, admin.id);
    if (!result.success) throw new Error(result.error);
  }],
];

const mkSession = async () =>
  (await db.insert(trainingSessions).values({
    organizationId: org, name: 'Acceleration', levels: ['high_school'], locationId: await fx.mkLocation(org),
    sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', spots: 6, bookingMode: 'open',
  } as any).returning())[0];

/**
 * An offer made after the deletion took its billing locks. `work` runs in a transaction that holds the offer, while the
 * deletion has the user row and waits for that offer.
 */
async function withLateOffer(
  remove: (id: string) => Promise<unknown>, athleteId: string, over: Parameters<typeof mkOffer>[1],
  work: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], late: Awaited<ReturnType<typeof mkOffer>>) => Promise<unknown>,
) {
  let releaseUser!: () => void;
  const userHeld = new Promise<void>((resolve) => { releaseUser = resolve; });
  let locked!: () => void;
  const userLocked = new Promise<void>((resolve) => { locked = resolve; });
  const holder = db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, athleteId)).for('no key update');
    locked();
    await userHeld;
  });
  await userLocked;
  const done = remove(athleteId);
  done.catch(() => {}); // awaited below
  await someoneWaits();
  const late = await mkOffer(athleteId, over);
  await db.transaction(async (tx) => {
    await tx.select({ id: billingOffers.id }).from(billingOffers).where(eq(billingOffers.id, late.id)).for('update');
    releaseUser();
    await holder;
    await someoneWaits(); // now for the offer
    await work(tx, late);
  });
  await done;
  return late;
}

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

describe.each(PATHS)('%s', (_name, remove) => {
  it('keeps every subscription without the athlete, marks the live ones and hands them over after the commit', async () => {
    const athlete = await fx.mkUser('a', { [org]: 'athlete' });
    const sibling = await fx.mkUser('b', { [org]: 'athlete' });
    const live = [];
    for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'] as const) live.push(await mkSub(athlete.id, { status }));
    live.push(await mkSub(athlete.id, { organizationId: otherOrg }));
    const over = [await mkSub(athlete.id, { status: 'canceled' }), await mkSub(athlete.id, { status: 'incomplete_expired' })];
    const theirs = await mkSub(sibling.id);
    const theirOffer = await mkOffer(sibling.id, { checkoutSessionId: `cs_${uid()}` });
    const unused = [await mkOffer(athlete.id), await mkOffer(athlete.id, { status: 'withdrawn' }), await mkOffer(athlete.id, { status: 'completed' }), await mkOffer(athlete.id, { kind: 'one_time' })];
    const withPage = [
      await mkOffer(athlete.id, { organizationId: otherOrg, checkoutSessionId: `cs_${uid()}` }),
      await mkOffer(athlete.id, { status: 'completed', checkoutSessionId: `cs_${uid()}` }),
    ];

    let committed = false;
    cancelInStripe.mockImplementation(async () => { // on another connection: it sees only what is committed
      committed = (await sub(live[0].id)).cancelRequestedAt !== null;
    });
    await remove(athlete.id);

    for (const row of live) expect(await sub(row.id)).toMatchObject({ athleteId: null, status: row.status, needsDecision: true, cancelRequestedAt: expect.any(Date), acceptedTerms: TERMS });
    for (const row of over) expect(await sub(row.id)).toMatchObject({ athleteId: null, needsDecision: false, cancelRequestedAt: null, acceptedTerms: TERMS });
    for (const row of unused) expect(await offer(row.id)).toBeUndefined();
    for (const row of withPage) {
      expect(await offer(row.id)).toMatchObject({
        status: 'withdrawn', athleteId: null, recipientEmail: null, cancelRequestedAt: expect.any(Date), checkoutSessionId: row.checkoutSessionId, acceptedTerms: TERMS,
      });
    }
    expect(await sub(theirs.id)).toEqual(theirs);
    expect(await offer(theirOffer.id)).toEqual(theirOffer);

    expect(committed).toBe(true);
    expect(cancelInStripe).toHaveBeenCalledTimes(1);
    const [handed] = cancelInStripe.mock.calls[0];
    expect([...handed.subscriptionIds].sort()).toEqual(live.map((r) => r.stripeSubscriptionId).sort());
    expect([...handed.checkoutSessionIds].sort()).toEqual(withPage.map((r) => r.checkoutSessionId).sort());
  });

  it('an athlete who pays for themself is no longer named as the payer either', async () => {
    const athlete = await fx.mkUser('z', { [org]: 'athlete' });
    const parent = await fx.mkUser('p', { [org]: 'parent' });
    const own = [await mkSub(athlete.id, { payerUserId: athlete.id }), await mkSub(athlete.id, { payerUserId: athlete.id, status: 'canceled' })];
    const byParent = [await mkSub(athlete.id, { payerUserId: parent.id }), await mkSub(athlete.id, { payerUserId: parent.id, status: 'canceled' })];
    await remove(athlete.id);
    for (const row of own) expect(await sub(row.id)).toMatchObject({ athleteId: null, payerUserId: null });
    for (const row of byParent) expect(await sub(row.id)).toMatchObject({ athleteId: null, payerUserId: parent.id });
  });

  it('a subscription that the deleted person only pays keeps charging', async () => {
    const parent = await fx.mkUser('p', { [org]: 'parent' });
    const child = await fx.mkUser('c', { [org]: 'athlete' });
    const paid = await mkSub(child.id, { payerUserId: parent.id });
    await remove(parent.id);
    expect(await sub(paid.id)).toMatchObject({ athleteId: child.id, needsDecision: false, cancelRequestedAt: null });
  });

  it('sees a match and an offer that commit between the billing lock and the user lock', async () => {
    const athlete = await fx.mkUser('m', { [org]: 'athlete' });
    const unmatched = await mkSub(null, { source: 'payment_link_or_dashboard' });
    let late!: Awaited<ReturnType<typeof mkOffer>>;
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // As a match does: it holds the user row while the deletion, which found no billing row to lock, waits for it
      await tx.select({ id: users.id }).from(users).where(eq(users.id, athlete.id)).for('no key update');
      done = remove(athlete.id);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      await tx.update(billingSubscriptions).set({ athleteId: athlete.id, matchedBy: admin.id }).where(eq(billingSubscriptions.id, unmatched.id));
      [late] = await tx.insert(billingOffers).values({
        organizationId: org, kind: 'subscription', source: 'staff', athleteId: athlete.id, stripePriceId: 'price_1', expiresAt: NOW, checkoutSessionId: `cs_${uid()}`,
      }).returning();
    });
    await done;
    expect(await sub(unmatched.id)).toMatchObject({ athleteId: null, needsDecision: true, cancelRequestedAt: expect.any(Date) });
    expect(await offer(late.id)).toMatchObject({ athleteId: null, status: 'withdrawn', cancelRequestedAt: expect.any(Date) });
    expect(cancelInStripe).toHaveBeenCalledWith(expect.objectContaining({ subscriptionIds: [unmatched.stripeSubscriptionId], checkoutSessionIds: [late.checkoutSessionId] }));
  });

  it('sees a subscription that the sync of such a late offer is still saving', async () => {
    const athlete = await fx.mkUser('s', { [org]: 'athlete' });
    let synced!: Awaited<ReturnType<typeof mkSub>>;
    await withLateOffer(remove, athlete.id, { checkoutSessionId: `cs_${uid()}` }, async (tx, late) => {
      [synced] = await tx.insert(billingSubscriptions).values({
        organizationId: org, athleteId: athlete.id, offerId: late.id, stripeSubscriptionId: `sub_${uid()}`, stripeCustomerId: 'cus_1', stripePriceId: 'price_1', stripeProductId: 'prod_1',
        planName: 'Plan', currency: 'usd', interval: 'month', intervalCount: 1, status: 'active', startedAt: NOW, source: 'checkout', syncedAt: NOW,
      }).returning();
    });
    expect(await sub(synced.id)).toMatchObject({ athleteId: null, needsDecision: true, cancelRequestedAt: expect.any(Date) });
  });

  it('keeps such a late offer, marked, when "Pay" is just storing its Checkout page', async () => {
    const athlete = await fx.mkUser('g', { [org]: 'athlete' });
    const page = `cs_${uid()}`;
    const late = await withLateOffer(remove, athlete.id, {}, (tx, { id }) => tx.update(billingOffers).set({ checkoutSessionId: page }).where(eq(billingOffers.id, id)));
    expect(await offer(late.id)).toMatchObject({ athleteId: null, recipientEmail: null, status: 'withdrawn', cancelRequestedAt: expect.any(Date), checkoutSessionId: page });
    expect(cancelInStripe).toHaveBeenCalledWith({ subscriptionIds: [], checkoutSessionIds: [page] });
  });

  it.each(['athlete', 'payer', 'offer'] as const)('waits for a sync (%s) before it locks the user row, so the two cannot deadlock', async (as) => {
    const person = await fx.mkUser('w', { [org]: 'athlete' });
    const held = as === 'offer'
      ? (await mkOffer(person.id, { checkoutSessionId: `cs_${uid()}` })).checkoutSessionId!
      : (await mkSub(as === 'athlete' ? person.id : null, as === 'payer' ? { payerUserId: person.id } : {})).stripeSubscriptionId;
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await lockStripeObjects(tx, [held]);
      done = remove(person.id);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      // Fails at once if the deletion holds it
      await tx.select({ id: users.id }).from(users).where(eq(users.id, person.id)).for('update', { noWait: true });
    });
    await done;
  });

  it('nothing changes and nothing is cancelled when the deletion rolls back', async () => {
    const athlete = await fx.mkUser('r', { [org]: 'athlete' });
    const kept = await mkSub(athlete.id);
    const keptOffer = await mkOffer(athlete.id);
    const fail = sql.raw(`bdel_fail_${uid()}`);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The last step of every path changes or deletes the user row
    await db.execute(sql`CREATE FUNCTION ${fail}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'bdel'; END $$`);
    await db.execute(sql`CREATE TRIGGER ${fail} BEFORE UPDATE OR DELETE ON users FOR EACH ROW WHEN (OLD.id = ${sql.raw(`'${athlete.id}'`)}) EXECUTE FUNCTION ${fail}()`);
    try {
      await expect(remove(athlete.id)).rejects.toThrow();
    } finally {
      await db.execute(sql`DROP FUNCTION ${fail}() CASCADE`);
      quiet.mockRestore();
    }
    expect(await sub(kept.id)).toEqual(kept);
    expect(await offer(keptOffer.id)).toEqual(keptOffer);
    expect(cancelInStripe).not.toHaveBeenCalled();
  });
});

/** processDeletion lists the same counts in its own audit row */
describe.each(PATHS.filter(([name]) => name !== 'processDeletion'))('%s and the audit log', (_name, remove) => {
  const auditOf = (id: string) => db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, 'user_deleted')));

  it('records who caused a cancel and how many rows it reached, without a Stripe ID or address', async () => {
    const athlete = await fx.mkUser('h', { [org]: 'athlete' });
    await mkSub(athlete.id);
    await mkSub(athlete.id, { status: 'canceled' });
    await mkOffer(athlete.id);
    await mkOffer(athlete.id, { status: 'withdrawn', checkoutSessionId: `cs_${uid()}` });
    await remove(athlete.id);
    const rows = await auditOf(athlete.id);
    expect(rows).toMatchObject([{ userId: admin.id, resourceType: 'user' }]);
    expect(JSON.parse(rows[0].details!)).toEqual({ billing: ['billing_subscriptions_unlinked (2)', 'billing_offers (1)', 'billing_offers_unlinked (1)'] });
  });

  it('records nothing for an athlete without billing rows', async () => {
    const athlete = await fx.mkUser('i', { [org]: 'athlete' });
    await remove(athlete.id);
    expect(await auditOf(athlete.id)).toEqual([]);
  });
});

describe('processDeletion', () => {
  it('waits for a check-in in progress and deletes what it writes', async () => {
    const athlete = await fx.mkUser('k', { [org]: 'athlete' });
    const session = await mkSession();
    const [booking] = await db.insert(sessionBookings).values({ organizationId: org, sessionId: session.id, athleteId: athlete.id, bookedBy: admin.id } as any).returning();
    const [, remove] = PATHS.find(([name]) => name === 'processDeletion')!;
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // The statements of setCheckIn, in its order
      await tx.select({ id: users.id }).from(users).where(eq(users.id, athlete.id)).for('key share');
      done = remove(athlete.id);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      await tx.update(sessionBookings).set({ checkedInAt: NOW, checkedInBy: admin.id }).where(eq(sessionBookings.id, booking.id));
      await tx.insert(sessionHistory).values({
        organizationId: org, entityType: 'booking', entityId: booking.id, athleteId: athlete.id, sessionId: session.id, action: 'checked_in', actorId: admin.id, actorType: 'coach',
      } as any);
    });
    await done;
    expect(await db.select().from(sessionHistory).where(eq(sessionHistory.athleteId, athlete.id))).toEqual([]);
    expect(await db.select().from(sessionBookings).where(eq(sessionBookings.athleteId, athlete.id))).toEqual([]);
  });
});

/** These lock the user row twice: NO KEY UPDATE, which lets a foreign key check through, and later in full */
describe.each(PATHS.filter(([name]) => name !== 'deleteUser'))('%s between its two locks on the user row', (_name, remove) => {
  /** Starts `write` while the deletion holds the first lock and waits for an offer; both must end without a deadlock */
  const during = async (athleteId: string, write: () => Promise<unknown>) => {
    let written!: Promise<unknown>;
    await withLateOffer(remove, athleteId, {}, async () => {
      written = write();
      written.catch(() => {}); // awaited below
      await someoneWaits(2);
    });
    return written;
  };

  it('a coach who completes an evaluation request for the athlete finds them gone', async () => {
    const athlete = await fx.mkUser('v', { [org]: 'athlete' });
    const [asked] = await db.insert(evaluationRequests).values({
      organizationId: org, sessionId: (await mkSession()).id, status: 'awaiting_payment', confirmedAt: NOW, holdUntil: NOW, parentFirstName: 'Pat', parentLastName: 'Lee',
      contactEmail: `bdel_${uid()}@example.com`, contactPhone: '555-0100', athleteFirstName: 'Test', athleteLastName: 'Kid', birthDate: '2016-03-01', sport: 'Soccer', injuryAnswer: 'no',
      confirmTokenHash: `HASH-${uid()}`,
    } as any).returning();
    await expect(during(athlete.id, () => completeRequest(asked.id, admin.id, { payment: 'paid', athleteId: athlete.id }, {}))).rejects.toMatchObject({ status: 404 });
    expect((await db.select().from(evaluationRequests).where(eq(evaluationRequests.id, asked.id)))[0]).toMatchObject({ status: 'awaiting_payment', athleteId: null, payment: null });
  });

  it('a consent request that is just starting stores nothing about the athlete', async () => {
    const athlete = await fx.mkUser('u', { [org]: 'athlete' });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await during(athlete.id, () => coppaService.initiateConsent({ athleteUserId: athlete.id, parentEmail: 'parent@example.com', organizationId: org }))).toMatchObject({ success: false });
      // success is also false when Postgres ends it for a deadlock
      expect(quiet.mock.calls.map(([, error]) => (error as any)?.cause?.code)).not.toContain('40P01');
    } finally {
      quiet.mockRestore();
    }
    expect(await db.select().from(parentalConsents).where(eq(parentalConsents.athleteUserId, athlete.id))).toEqual([]);
    expect((await db.select({ parentEmail: users.parentEmail }).from(users).where(eq(users.id, athlete.id)))[0]?.parentEmail ?? null).toBeNull();
  });
});

describe.each(PATHS)('%s and an evaluation request', (_name, remove) => {
  // One from before the account names no athlete and is found by its proven address
  it.each([['names the athlete', 'athlete'], ['names nobody', null]])('waits for a coach who answers one that %s, and for a cancelled session, before it locks more, so they cannot deadlock', async (_case, names) => {
    const email = `bdel_${uid()}@example.com`;
    const athlete = await fx.mkUser('e', { [org]: 'athlete' }, { emails: [email], oauthEmail: email, oauthEmailVerified: true, birthDate: '2016-03-01' });
    const session = await mkSession();
    const [asked] = await db.insert(evaluationRequests).values({
      organizationId: org, sessionId: session.id, athleteId: names && athlete.id, status: names ? 'awaiting_consent' : 'awaiting_payment', confirmedAt: NOW, holdUntil: NOW, parentFirstName: 'Pat', parentLastName: 'Lee',
      contactEmail: email, contactPhone: '555-0100', athleteFirstName: athlete.firstName, athleteLastName: 'Kid', birthDate: '2016-03-01', sport: 'Soccer', injuryAnswer: 'yes',
      confirmTokenHash: `HASH-${uid()}`,
    } as any).returning();
    let done!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // The session, then the request, then the athlete, as everywhere. noWait fails at once if the deletion holds the row.
      await tx.select({ id: trainingSessions.id }).from(trainingSessions).where(eq(trainingSessions.id, session.id)).for('no key update');
      done = remove(athlete.id);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      await tx.select({ id: evaluationRequests.id }).from(evaluationRequests).where(eq(evaluationRequests.id, asked.id)).for('update', { noWait: true });
      await tx.select({ id: users.id }).from(users).where(eq(users.id, athlete.id)).for('no key update', { noWait: true });
    });
    await done;
    expect(await db.select().from(evaluationRequests).where(eq(evaluationRequests.id, asked.id))).toEqual([]);
  });
});

describe('deleteAthlete with a condition', () => {
  it('asks only after the billing lock, and a refusal leaves everything', async () => {
    const athlete = await fx.mkUser('q', { [org]: 'athlete' });
    const kept = await mkSub(athlete.id);
    const mayDelete = vi.fn().mockResolvedValue(false);
    let done!: Promise<boolean>;
    await db.transaction(async (tx) => {
      await lockStripeObjects(tx, [kept.stripeSubscriptionId]);
      done = storage.deleteAthlete(athlete.id, mayDelete);
      await someoneWaits();
      expect(mayDelete).not.toHaveBeenCalled();
    });
    expect(await done).toBe(false);
    expect(mayDelete).toHaveBeenCalledTimes(1);
    expect(await sub(kept.id)).toEqual(kept);
    expect(cancelInStripe).not.toHaveBeenCalledWith(expect.objectContaining({ subscriptionIds: [kept.stripeSubscriptionId] }));
  });
});

describe('lockStripeObjects', () => {
  it('locks in ID order, whatever the order it is given', async () => {
    const [first, second] = [`sub_a${uid()}`, `sub_b${uid()}`];
    let both!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await lockStripeObjects(tx, [first]);
      both = db.transaction((other) => lockStripeObjects(other, [second, first]));
      both.catch(() => {}); // awaited below
      await someoneWaits();
      const [{ free }] = await tx.execute<{ free: boolean }>(sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${`billing:${second}`}, 0)) AS free`);
      expect(free).toBe(true); // the other one waits for the first and does not hold the second yet
    });
    await both;
  });
});

describe('lockAthleteBilling and closeOffers', () => {
  it('locks the offers of the athletes, and only theirs', async () => {
    const [a, b] = [await fx.mkUser('l', { [org]: 'athlete' }), await fx.mkUser('n', { [org]: 'athlete' })];
    const [mine, other] = [await mkOffer(a.id), await mkOffer(b.id)];
    await db.transaction(async (tx) => {
      await lockAthleteBilling(tx, [a.id]);
      const free = await db.select({ id: billingOffers.id }).from(billingOffers).where(inArray(billingOffers.id, [mine.id, other.id])).for('update', { skipLocked: true });
      expect(free).toEqual([{ id: other.id }]);
    });
  });

  it('closes the offers it is given and returns their Checkout pages', async () => {
    const athlete = await fx.mkUser('o', { [org]: 'athlete' });
    const page = `cs_${uid()}`;
    const [plan, once] = [await mkOffer(athlete.id, { checkoutSessionId: page }), await mkOffer(athlete.id, { kind: 'one_time' })];
    const pages = await db.transaction((tx) => closeOffers(tx, and(eq(billingOffers.athleteId, athlete.id), eq(billingOffers.status, 'open'))!, { status: 'withdrawn', withdrawnBy: admin.id }));
    expect(pages).toEqual([page]);
    for (const { id } of [plan, once]) expect(await offer(id)).toMatchObject({ status: 'withdrawn', withdrawnBy: admin.id, athleteId: athlete.id });
  });
});

describe('export', () => {
  it("holds the athlete's own plans and accepted terms, no address, Stripe ID or secret, and nothing of a sibling", async () => {
    const [athlete, sibling] = [await fx.mkUser('x', { [org]: 'athlete' }), await fx.mkUser('y', { [org]: 'athlete' })];
    await mkSub(athlete.id, { cancelAt: NOW, payerUserId: sibling.id });
    await mkOffer(athlete.id, { browserSecretHash: 'HASH', browserSecretExpiresAt: NOW, checkoutSessionId: 'cs_secret' });
    await mkSub(sibling.id, { planName: 'SIBLING', payerUserId: athlete.id });
    await mkOffer(sibling.id, { kind: 'one_time' });
    const { billing } = await (new CoppaExportService() as any).buildExportBundle(athlete.id);
    expect(billing).toEqual({
      subscriptions: [{ id: expect.any(String), organizationId: org, planName: 'Plan', status: 'active', startedAt: NOW, cancelAt: NOW, endedAt: null, acceptedTerms: TERMS, attestedAt: null }],
      offers: [{ id: expect.any(String), organizationId: org, kind: 'subscription', status: 'open', createdAt: expect.any(Date), acceptedTerms: TERMS, attestedAt: null }],
    });
  });
});

describe('deleteOrganization', () => {
  const refused = async (id: string, count: number) => {
    await expect(storage.deleteOrganization(id)).rejects.toThrow(new RegExp(`active dependencies: ${count} active subscriptions or open payments$`));
    expect(await storage.getOrganizationDependencyCounts(id)).toEqual({ users: 0, teams: 0, measurements: 0, billing: count });
  };

  it('is refused while Stripe can still charge, and goes through once nothing is left', async () => {
    const gone = await fx.mkOrg('gone');
    const live = await mkSub(null, { organizationId: gone, status: 'past_due' });
    const page = await mkOffer(admin.id, { organizationId: gone, athleteId: null, status: 'withdrawn', checkoutSessionId: `cs_${uid()}` });
    await refused(gone, 2);
    await db.update(billingOffers).set({ checkoutSessionId: null }).where(eq(billingOffers.id, page.id));
    await refused(gone, 1);
    // Ended in our copy, but the cancel is not confirmed yet
    await db.update(billingSubscriptions).set({ status: 'canceled', cancelRequestedAt: NOW }).where(eq(billingSubscriptions.id, live.id));
    await refused(gone, 1);
    await db.update(billingSubscriptions).set({ cancelRequestedAt: null }).where(eq(billingSubscriptions.id, live.id));
    await db.insert(billingCustomers).values({ organizationId: gone, email: 'parent@example.com', stripeCustomerId: `cus_${uid()}` });
    await storage.deleteOrganization(gone);
    expect(await sub(live.id)).toBeUndefined();
  });

  it('sees the Checkout page that "Pay" is just storing', async () => {
    const paying = await fx.mkOrg('paying');
    const { id } = await mkOffer(admin.id, { organizationId: paying });
    let done!: Promise<void>;
    await db.transaction(async (tx) => {
      await tx.select({ id: billingOffers.id }).from(billingOffers).where(eq(billingOffers.id, id)).for('update');
      done = storage.deleteOrganization(paying);
      done.catch(() => {}); // awaited below
      await someoneWaits();
      await tx.update(billingOffers).set({ checkoutSessionId: `cs_${uid()}` }).where(eq(billingOffers.id, id));
    });
    await expect(done).rejects.toThrow(/active dependencies: 1 active subscriptions or open payments$/);
    expect(await offer(id)).toBeDefined();
  });
});
