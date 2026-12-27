/**
 * An athlete's subscriptions and offers (AM-FEAT-039) when the athlete or the organization is deleted, or the family asks
 * for their data. storage.ts imports this module, so it never imports storage.
 *
 * Lock order, everywhere: the Stripe objects in ID order, the offer rows, the session and its evaluation request, the user row.
 */

import { and, count, eq, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../db';
import { auditLogs } from '@shared/schema/tables/auth';
import { billingOffers, billingSubscriptions, type BillingOffer } from '@shared/schema/tables/billing';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Stripe charges nothing more for these */
const OVER: Array<(typeof billingSubscriptions.$inferSelect)['status']> = ['canceled', 'incomplete_expired'];

/** What to stop in Stripe once the transaction has committed */
export interface StripeBillingIds {
  subscriptionIds: string[];
  checkoutSessionIds: string[];
}

export const NO_STRIPE_BILLING: StripeBillingIds = { subscriptionIds: [], checkoutSessionIds: [] };

/** Until the end of the transaction, nothing else syncs, matches or deletes these subscriptions and Checkout pages. Before any row lock. */
export async function lockStripeObjects(tx: Tx, stripeIds: string[]): Promise<void> {
  for (const stripeId of [...new Set(stripeIds)].sort()) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:${stripeId}`}, 0))`);
  }
}

/**
 * The first statement of every transaction that deletes or merges these people. What they pay counts too: deleting the
 * user row changes payer_user_id. A sync or match that commits before the user row is locked can still add rows, so read
 * the billing rows again after that lock.
 * Accepted: if such a late row is itself synced at that moment and the sync also needs the user row (to lift a pause), the
 * two deadlock. Postgres ends one of them; the webhook or the deletion is then tried again.
 */
export async function lockAthleteBilling(tx: Tx, userIds: string[]): Promise<void> {
  const subscriptions = await tx.select({ id: billingSubscriptions.stripeSubscriptionId }).from(billingSubscriptions)
    .where(or(inArray(billingSubscriptions.athleteId, userIds), inArray(billingSubscriptions.payerUserId, userIds)));
  const pages = await tx.select({ id: billingOffers.checkoutSessionId }).from(billingOffers)
    .where(and(inArray(billingOffers.athleteId, userIds), isNotNull(billingOffers.checkoutSessionId)));
  await lockStripeObjects(tx, [...subscriptions, ...pages].map((row) => row.id!));
  await tx.select({ id: billingOffers.id }).from(billingOffers).where(inArray(billingOffers.athleteId, userIds)).orderBy(billingOffers.id).for('update');
}

/** The database half of closing offers. Returns the Checkout pages to expire in Stripe after the commit. */
export async function closeOffers(
  tx: Tx, which: SQL, to: { status: 'completed' | 'withdrawn' } & Partial<Pick<BillingOffer, 'withdrawnBy' | 'athleteId' | 'recipientEmail' | 'cancelRequestedAt'>>,
): Promise<string[]> {
  const closed = await tx.update(billingOffers).set({ ...to, updatedAt: new Date() }).where(which).returning({ page: billingOffers.checkoutSessionId });
  return closed.flatMap(({ page }) => page ?? []);
}

/**
 * Takes the athlete out of every billing row, in every organization. Call it after lockAthleteBilling and the lock on the
 * user row; READ COMMITTED, so these statements see what committed in between.
 * - A subscription stays as the payer's record, unless the athlete paid for themself: then it names nobody. One that can
 *   still charge is marked, so the daily job cancels it if the call after the commit does not.
 * - An offer goes, unless it has a Checkout page: that may have been paid a moment ago, and the mark is how the sync
 *   knows to cancel what it started.
 * categories: for the audit log of a COPPA deletion.
 */
export async function deleteAthleteBilling(tx: Tx, athleteId: string): Promise<{ stripe: StripeBillingIds; categories: string[] }> {
  const now = new Date();
  // The offers first: a sync holds the offer while it saves the subscription, so the next statements see that row
  const deleted = await tx.delete(billingOffers)
    .where(and(eq(billingOffers.athleteId, athleteId), isNull(billingOffers.checkoutSessionId))).returning({ id: billingOffers.id });
  const checkoutSessionIds = await closeOffers(tx, eq(billingOffers.athleteId, athleteId), { status: 'withdrawn', athleteId: null, recipientEmail: null, cancelRequestedAt: now });

  const ofAthlete = eq(billingSubscriptions.athleteId, athleteId);
  const unnamed = { athleteId: null, payerUserId: sql`NULLIF(${billingSubscriptions.payerUserId}, ${athleteId})`, updatedAt: now };
  const live = await tx.update(billingSubscriptions)
    .set({ ...unnamed, cancelRequestedAt: now, needsDecision: true })
    .where(and(ofAthlete, notInArray(billingSubscriptions.status, OVER)))
    .returning({ id: billingSubscriptions.stripeSubscriptionId });
  const over = await tx.update(billingSubscriptions).set(unnamed).where(ofAthlete).returning({ id: billingSubscriptions.id });

  const categories: string[] = [];
  if (live.length + over.length > 0) categories.push(`billing_subscriptions_unlinked (${live.length + over.length})`);
  if (deleted.length > 0) categories.push(`billing_offers (${deleted.length})`);
  if (checkoutSessionIds.length > 0) categories.push(`billing_offers_unlinked (${checkoutSessionIds.length})`);
  return { stripe: { subscriptionIds: live.map((row) => row.id), checkoutSessionIds }, categories };
}

/**
 * Who caused the cancel, in the transaction of the deletion. actorId: none for a job or a failed registration.
 * A new action name needs a migration: audit_logs_action_valid lists them, and a database made with db:push lacks that check.
 */
export async function auditBillingDeletion(tx: Tx, athleteId: string, actorId: string | undefined, categories: string[]): Promise<void> {
  if (categories.length === 0) return;
  await tx.insert(auditLogs).values({ userId: actorId, action: 'user_deleted', resourceType: 'user', resourceId: athleteId, details: JSON.stringify({ billing: categories }) });
}

/**
 * Moves what the source has and what they pay to the target, in EVERY organization unless one is given. All offers move,
 * closed ones too: a late payment would otherwise land on the account that is gone. Where both have an open plan offer
 * the target's stays and the source's is closed. Call it after lockAthleteBilling and the lock on both user rows, like
 * deleteAthleteBilling, and in the same order: the offers first.
 * Code that creates an offer or matches a subscription must, after the Stripe and offer locks and before writing the row,
 * lock the athlete and the payer FOR SHARE, and refuse a deleted one. The foreign key alone does not wait for a merge, and
 * the new row would stay on the source.
 */
export async function mergeAthleteBilling(
  tx: Tx, sourceId: string, targetId: string, { organizationId, actorId }: { organizationId?: string; actorId?: string } = {},
): Promise<{ stripe: StripeBillingIds; counts: Record<string, number> }> {
  const ofSourceOffers = and(eq(billingOffers.athleteId, sourceId), organizationId ? eq(billingOffers.organizationId, organizationId) : undefined)!;
  // The conditions of billing_offers_one_open_plan_uniq. Not marked for cancelling: a payment just made is still the athlete's.
  const checkoutSessionIds = await closeOffers(tx, and(
    ofSourceOffers, eq(billingOffers.status, 'open'), eq(billingOffers.source, 'staff'), eq(billingOffers.kind, 'subscription'),
    sql`EXISTS (SELECT 1 FROM ${billingOffers} t WHERE t.athlete_id = ${targetId} AND t.organization_id = ${billingOffers.organizationId}
      AND t.status = 'open' AND t.source = 'staff' AND t.kind = 'subscription')`,
  )!, { status: 'withdrawn', withdrawnBy: actorId });
  const updatedAt = new Date();
  const offers = await tx.update(billingOffers).set({ athleteId: targetId, updatedAt }).where(ofSourceOffers).returning({ id: billingOffers.id });

  const inOrganization = organizationId ? eq(billingSubscriptions.organizationId, organizationId) : undefined;
  const has = await tx.update(billingSubscriptions).set({ athleteId: targetId, updatedAt }).where(and(eq(billingSubscriptions.athleteId, sourceId), inOrganization)).returning({ id: billingSubscriptions.id });
  const pays = await tx.update(billingSubscriptions).set({ payerUserId: targetId, updatedAt }).where(and(eq(billingSubscriptions.payerUserId, sourceId), inOrganization)).returning({ id: billingSubscriptions.id });
  return {
    stripe: { subscriptionIds: [], checkoutSessionIds },
    counts: { billingSubscriptionsTransferred: has.length, billingPayerSubscriptionsTransferred: pays.length, billingOffersTransferred: offers.length },
  };
}

/**
 * Cancels the subscriptions and expires the Checkout pages, after the deletion or merge has committed. Must never throw:
 * what committed stands, and the daily job retries.
 * shortcut: does nothing until the Stripe client exists (AM-FEAT-039 PR 2.1); no billing rows can exist before it.
 */
export async function cancelBillingInStripe(_ids: StripeBillingIds): Promise<void> {}

/** Subscriptions and Checkout pages that can still charge someone, or whose cancel Stripe has not confirmed */
export async function countOpenBilling(tx: Tx, organizationId: string): Promise<number> {
  const [subscriptions] = await tx.select({ n: count() }).from(billingSubscriptions).where(and(
    eq(billingSubscriptions.organizationId, organizationId),
    or(notInArray(billingSubscriptions.status, OVER), isNotNull(billingSubscriptions.cancelRequestedAt)),
  ));
  const [pages] = await tx.select({ n: count() }).from(billingOffers)
    .where(and(eq(billingOffers.organizationId, organizationId), isNotNull(billingOffers.checkoutSessionId)));
  return subscriptions.n + pages.n;
}

export type AthleteBillingExport = Awaited<ReturnType<typeof exportAthleteBilling>>;

/** Only rows about the athlete, not what they pay for someone else. No Stripe IDs, and not the address of the other parent. */
export async function exportAthleteBilling(athleteId: string) {
  return {
    subscriptions: await db.select({
      id: billingSubscriptions.id,
      organizationId: billingSubscriptions.organizationId,
      planName: billingSubscriptions.planName,
      status: billingSubscriptions.status,
      startedAt: billingSubscriptions.startedAt,
      cancelAt: billingSubscriptions.cancelAt,
      endedAt: billingSubscriptions.endedAt,
      acceptedTerms: billingSubscriptions.acceptedTerms,
      attestedAt: billingSubscriptions.attestedAt,
    }).from(billingSubscriptions).where(eq(billingSubscriptions.athleteId, athleteId)),
    offers: await db.select({
      id: billingOffers.id,
      organizationId: billingOffers.organizationId,
      kind: billingOffers.kind,
      status: billingOffers.status,
      createdAt: billingOffers.createdAt,
      acceptedTerms: billingOffers.acceptedTerms,
      attestedAt: billingOffers.attestedAt,
    }).from(billingOffers).where(eq(billingOffers.athleteId, athleteId)),
  };
}
