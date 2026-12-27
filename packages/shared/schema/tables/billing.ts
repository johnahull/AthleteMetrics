/**
 * Stripe subscription billing (AM-FEAT-039)
 *
 * Stripe is the source of truth: these tables tie its objects to an athlete and copy what staff see. Never a card number,
 * a billing address or a price written in code. The SQL migration (0210) must match this file exactly.
 *
 * - Every table has organization_id ON DELETE CASCADE.
 * - Every reference to a person or an offer is ON DELETE SET NULL, not CASCADE: a deleted athlete must not hide a
 *   subscription that still charges. They are single-column keys, because SET NULL on a composite key would also clear
 *   organization_id, so the code checks that an athlete and an offer are of this organization.
 * - Two deletion paths only soft-delete the user, so SET NULL does not fire: services/athlete-billing-data.ts clears and
 *   exports the rows of an athlete. A new table with an athlete_id must be added there.
 */

import { sql, type AnyColumn } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, date, boolean, integer, jsonb, index, uniqueIndex, unique, check } from "drizzle-orm/pg-core";
import {
  billingIntervalEnum, billingOfferKindEnum, billingOfferSourceEnum, billingOfferStatusEnum, billingSubscriptionSourceEnum, billingSubscriptionStatusEnum,
} from "../enums";
import { organizations, users } from "./core";

const id = () => varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`);
const organizationId = () => varchar("organization_id", { length: 36 }).notNull().references(() => organizations.id, { onDelete: "cascade" });
const person = (name: string) => varchar(name, { length: 36 }).references(() => users.id, { onDelete: "set null" });
const instant = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => instant("created_at").defaultNow().notNull();
const updatedAt = () => instant("updated_at").defaultNow().notNull();
const oneOf = (column: AnyColumn, values: readonly string[]) => sql`${column} IN (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`;

/** The Stripe Customer to reuse for staff offers to one address, so siblings share one */
export const billingCustomers = pgTable("billing_customers", {
  id: id(),
  organizationId: organizationId(),
  // The recipient an admin confirmed, always lowercase
  email: text("email").notNull(),
  stripeCustomerId: text("stripe_customer_id").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  orgEmailUnique: unique("billing_customers_org_email_unique").on(table.organizationId, table.email),
  stripeCustomerUnique: unique("billing_customers_stripe_customer_id_unique").on(table.stripeCustomerId),
  emailLower: check("billing_customers_email_lower", sql`${table.email} = lower(${table.email})`),
}));

/** A plan, or a one-time payment, offered to one athlete through a personal link */
export const billingOffers = pgTable("billing_offers", {
  id: id(),
  organizationId: organizationId(),
  kind: text("kind", { enum: billingOfferKindEnum }).notNull(),
  source: text("source", { enum: billingOfferSourceEnum }).notNull(),
  athleteId: person("athlete_id"),
  stripePriceId: text("stripe_price_id").notNull(),
  stripeCouponId: text("stripe_coupon_id"),
  // The last day of the discount, in the organization's time zone
  discountValidUntil: date("discount_valid_until"),
  status: text("status", { enum: billingOfferStatusEnum }).default("open").notNull(),
  // The latest Checkout page. Cleared once the offer is closed and the page is known to be expired or synced.
  checkoutSessionId: text("checkout_session_id"),
  // The athlete was deleted while a Checkout page existed: cancel whatever it started
  cancelRequestedAt: instant("cancel_requested_at"),
  recipientEmail: text("recipient_email"),
  // The link's code is derived from the version, so raising it ends the old link
  linkVersion: integer("link_version").default(1).notNull(),
  expiresAt: instant("expires_at").notNull(),
  // SHA-256 of the secret of the browser that pressed "Pay"
  browserSecretHash: varchar("browser_secret_hash", { length: 64 }),
  browserSecretExpiresAt: instant("browser_secret_expires_at"),
  clearWhenPaid: boolean("clear_when_paid").default(false).notNull(),
  reminderOff: boolean("reminder_off").default(false).notNull(),
  // First shown, copied or emailed; saving an offer sends nothing
  givenAt: instant("given_at"),
  emailedAt: instant("emailed_at"),
  openedAt: instant("opened_at"),
  reminderSentAt: instant("reminder_sent_at"),
  renewedAt: instant("renewed_at"),
  // What the payer agreed to at "Pay", and when the box was ticked
  acceptedTerms: jsonb("accepted_terms"),
  attestedAt: instant("attested_at"),
  createdBy: person("created_by"),
  withdrawnBy: person("withdrawn_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  oneOpenPlan: uniqueIndex("billing_offers_one_open_plan_uniq").on(table.organizationId, table.athleteId)
    .where(sql`${table.status} = 'open' AND ${table.source} = 'staff' AND ${table.kind} = 'subscription'`),
  orgIdx: index("billing_offers_org_idx").on(table.organizationId),
  athleteIdx: index("billing_offers_athlete_idx").on(table.athleteId),
  kindValid: check("billing_offers_kind_valid", oneOf(table.kind, billingOfferKindEnum)),
  sourceValid: check("billing_offers_source_valid", oneOf(table.source, billingOfferSourceEnum)),
  statusValid: check("billing_offers_status_valid", oneOf(table.status, billingOfferStatusEnum)),
  browserSecretExpires: check("billing_offers_browser_secret_expires", sql`(${table.browserSecretHash} IS NULL) = (${table.browserSecretExpiresAt} IS NULL)`),
}));

/**
 * One row per Stripe subscription, copied from Stripe at each sync. An athlete can have several: Stripe can hold two, and
 * a constraint here would only hide one.
 */
export const billingSubscriptions = pgTable("billing_subscriptions", {
  id: id(),
  organizationId: organizationId(),
  // NULL: not matched to an athlete yet, or the athlete was deleted
  athleteId: person("athlete_id"),
  // Most payers have no account
  payerUserId: person("payer_user_id"),
  stripeSubscriptionId: text("stripe_subscription_id").notNull(),
  stripeCustomerId: text("stripe_customer_id").notNull(),
  stripePriceId: text("stripe_price_id").notNull(),
  stripeProductId: text("stripe_product_id").notNull(),
  planName: text("plan_name").notNull(),
  // In the smallest unit of the currency. NULL: Stripe gives no single amount for a price with tiers or fractions of a cent.
  unitAmount: integer("unit_amount"),
  currency: text("currency").notNull(),
  interval: text("interval", { enum: billingIntervalEnum }).notNull(),
  intervalCount: integer("interval_count").notNull(),
  status: text("status", { enum: billingSubscriptionStatusEnum }).notNull(),
  collectionPaused: boolean("collection_paused").default(false).notNull(),
  startedAt: instant("started_at").notNull(),
  // The scheduled end
  cancelAt: instant("cancel_at"),
  currentPeriodEnd: instant("current_period_end"),
  endedAt: instant("ended_at"),
  source: text("source", { enum: billingSubscriptionSourceEnum }).notNull(),
  offerId: varchar("offer_id", { length: 36 }).references(() => billingOffers.id, { onDelete: "set null" }),
  matchedBy: person("matched_by"),
  matchedAt: instant("matched_at"),
  // The athlete was deleted: cancel it in Stripe. Cleared when Stripe confirms.
  cancelRequestedAt: instant("cancel_requested_at"),
  needsDecision: boolean("needs_decision").default(false).notNull(),
  // What has been emailed, so the daily job can send what a crash left out
  termsEmailedAt: instant("terms_emailed_at"),
  cancelEmailedAt: instant("cancel_emailed_at"),
  adminEmailedStatus: text("admin_emailed_status"),
  // Copied from the offer, and kept after the athlete is deleted: the proof of the agreement. No athlete details.
  acceptedTerms: jsonb("accepted_terms"),
  attestedAt: instant("attested_at"),
  syncedAt: instant("synced_at").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => ({
  stripeSubscriptionUnique: unique("billing_subscriptions_stripe_subscription_id_unique").on(table.stripeSubscriptionId),
  orgIdx: index("billing_subscriptions_org_idx").on(table.organizationId),
  athleteIdx: index("billing_subscriptions_athlete_idx").on(table.athleteId),
  payerIdx: index("billing_subscriptions_payer_idx").on(table.payerUserId),
  customerIdx: index("billing_subscriptions_customer_idx").on(table.stripeCustomerId),
  offerIdx: index("billing_subscriptions_offer_idx").on(table.offerId),
  statusValid: check("billing_subscriptions_status_valid", oneOf(table.status, billingSubscriptionStatusEnum)),
  sourceValid: check("billing_subscriptions_source_valid", oneOf(table.source, billingSubscriptionSourceEnum)),
  intervalValid: check("billing_subscriptions_interval_valid", oneOf(table.interval, billingIntervalEnum)),
}));

export type BillingCustomer = typeof billingCustomers.$inferSelect;
export type BillingOffer = typeof billingOffers.$inferSelect;
export type BillingSubscription = typeof billingSubscriptions.$inferSelect;
