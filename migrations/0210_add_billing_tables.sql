-- Migration 0210: Stripe subscription billing (AM-FEAT-039)
--
-- 1. billing_customers: the Stripe Customer to reuse for staff offers to one address.
-- 2. billing_offers: a plan or one-time payment offered to one athlete; one open plan offer per athlete.
-- 3. billing_subscriptions: one row per Stripe subscription. A deleted athlete, payer or offer is SET NULL, so the
--    record of a subscription that still charges stays.
-- 4. session_settings.enrollment_agreement_url and enrollment_agreement_version: what a payer agrees to.
-- Must match packages/shared/schema/tables/billing.ts and session-settings.ts (CI builds its DB with db:push). Needs 0198.
-- IDEMPOTENT: safe to run multiple times.

CREATE TABLE IF NOT EXISTS billing_customers (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  stripe_customer_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT billing_customers_org_email_unique UNIQUE (organization_id, email),
  CONSTRAINT billing_customers_stripe_customer_id_unique UNIQUE (stripe_customer_id),
  CONSTRAINT billing_customers_email_lower CHECK (email = lower(email))
);

CREATE TABLE IF NOT EXISTS billing_offers (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  athlete_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  stripe_price_id TEXT NOT NULL,
  stripe_coupon_id TEXT,
  discount_valid_until DATE,
  status TEXT NOT NULL DEFAULT 'open',
  checkout_session_id TEXT,
  cancel_requested_at TIMESTAMPTZ,
  recipient_email TEXT,
  link_version INTEGER NOT NULL DEFAULT 1,
  expires_at TIMESTAMPTZ NOT NULL,
  browser_secret_hash VARCHAR(64),
  browser_secret_expires_at TIMESTAMPTZ,
  clear_when_paid BOOLEAN NOT NULL DEFAULT false,
  reminder_off BOOLEAN NOT NULL DEFAULT false,
  given_at TIMESTAMPTZ,
  emailed_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  reminder_sent_at TIMESTAMPTZ,
  renewed_at TIMESTAMPTZ,
  accepted_terms JSONB,
  attested_at TIMESTAMPTZ,
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  withdrawn_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT billing_offers_kind_valid CHECK (kind IN ('subscription', 'one_time')),
  CONSTRAINT billing_offers_source_valid CHECK (source IN ('staff', 'website')),
  CONSTRAINT billing_offers_status_valid CHECK (status IN ('open', 'completed', 'withdrawn')),
  CONSTRAINT billing_offers_browser_secret_expires CHECK ((browser_secret_hash IS NULL) = (browser_secret_expires_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS billing_offers_one_open_plan_uniq ON billing_offers (organization_id, athlete_id)
  WHERE status = 'open' AND source = 'staff' AND kind = 'subscription';
CREATE INDEX IF NOT EXISTS billing_offers_org_idx ON billing_offers (organization_id);
CREATE INDEX IF NOT EXISTS billing_offers_athlete_idx ON billing_offers (athlete_id);

CREATE TABLE IF NOT EXISTS billing_subscriptions (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  athlete_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  payer_user_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  stripe_subscription_id TEXT NOT NULL,
  stripe_customer_id TEXT NOT NULL,
  stripe_price_id TEXT NOT NULL,
  stripe_product_id TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  unit_amount INTEGER,
  currency TEXT NOT NULL,
  interval TEXT NOT NULL,
  interval_count INTEGER NOT NULL,
  status TEXT NOT NULL,
  collection_paused BOOLEAN NOT NULL DEFAULT false,
  started_at TIMESTAMPTZ NOT NULL,
  cancel_at TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  source TEXT NOT NULL,
  offer_id VARCHAR(36) REFERENCES billing_offers(id) ON DELETE SET NULL,
  matched_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  matched_at TIMESTAMPTZ,
  cancel_requested_at TIMESTAMPTZ,
  needs_decision BOOLEAN NOT NULL DEFAULT false,
  terms_emailed_at TIMESTAMPTZ,
  cancel_emailed_at TIMESTAMPTZ,
  admin_emailed_status TEXT,
  accepted_terms JSONB,
  attested_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT billing_subscriptions_stripe_subscription_id_unique UNIQUE (stripe_subscription_id),
  CONSTRAINT billing_subscriptions_status_valid CHECK (status IN ('active', 'trialing', 'past_due', 'unpaid', 'paused', 'canceled', 'incomplete', 'incomplete_expired')),
  CONSTRAINT billing_subscriptions_source_valid CHECK (source IN ('checkout', 'payment_link_or_dashboard')),
  CONSTRAINT billing_subscriptions_interval_valid CHECK (interval IN ('day', 'week', 'month', 'year'))
);
CREATE INDEX IF NOT EXISTS billing_subscriptions_org_idx ON billing_subscriptions (organization_id);
CREATE INDEX IF NOT EXISTS billing_subscriptions_athlete_idx ON billing_subscriptions (athlete_id);
CREATE INDEX IF NOT EXISTS billing_subscriptions_payer_idx ON billing_subscriptions (payer_user_id);
CREATE INDEX IF NOT EXISTS billing_subscriptions_customer_idx ON billing_subscriptions (stripe_customer_id);
CREATE INDEX IF NOT EXISTS billing_subscriptions_offer_idx ON billing_subscriptions (offer_id);

ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS enrollment_agreement_url TEXT;
ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS enrollment_agreement_version DATE;
