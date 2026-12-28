/** Billing rows and lock waits for the integration tests of athlete-billing-data.ts (AM-FEAT-039) */
import crypto from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import { db } from '../../packages/api/db';
import { billingOffers, billingSubscriptions } from '@shared/schema';

export const uid = () => crypto.randomBytes(6).toString('hex');
export const NOW = new Date('2027-01-05T12:00:00Z');

export const insertSubscription = async (values: { organizationId: string } & Partial<typeof billingSubscriptions.$inferInsert>) =>
  (await db.insert(billingSubscriptions).values({
    stripeSubscriptionId: `sub_${uid()}`, stripeCustomerId: 'cus_1', stripePriceId: 'price_1', stripeProductId: 'prod_1', planName: 'Plan',
    unitAmount: 100, currency: 'usd', interval: 'month', intervalCount: 1, status: 'active', startedAt: NOW, source: 'checkout', syncedAt: NOW, ...values,
  }).returning())[0];
export const insertOffer = async (values: { organizationId: string } & Partial<typeof billingOffers.$inferInsert>) =>
  (await db.insert(billingOffers).values({
    kind: 'subscription', source: 'staff', stripePriceId: 'price_1', expiresAt: NOW, recipientEmail: 'parent@example.com', ...values,
  }).returning())[0];
export const sub = async (id: string) => (await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, id)))[0];
export const offer = async (id: string) => (await db.select().from(billingOffers).where(eq(billingOffers.id, id)))[0];

/** Until a transaction of this database waits for a lock, or n of them */
export const someoneWaits = (n = 1, timeout = 5000) => vi.waitFor(async () => {
  const waiting = await db.execute(sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
  expect(waiting.length).toBeGreaterThanOrEqual(n);
}, { timeout, interval: 20 });
