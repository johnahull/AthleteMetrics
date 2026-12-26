/**
 * Migration 0210: the billing tables and the enrollment agreement settings (AM-FEAT-039). Compares what db:push made with
 * what the SQL file makes. Runs in a rolled-back transaction on a disposable database only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0210_add_billing_tables';
const TABLES = ['billing_customers', 'billing_offers', 'billing_subscriptions'];

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

describe.skipIf(!isDisposableTestDb)('Migration 0210: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => { sql = postgres(dbUrl, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await sql.end(); });

  it('makes what the Drizzle schema declares, can run twice, keeps the rules, and down drops only its own', async () => {
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx: any) => {
      const shape = async () => ({
        columns: [...await tx`SELECT table_name, column_name, data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND (table_name = ANY(${TABLES}) OR (table_name = 'session_settings' AND column_name LIKE 'enrollment_agreement%')) ORDER BY 1, 2`],
        // db:push and Postgres name primary and foreign keys differently; the definition is what counts
        constraints: [...await tx`SELECT conrelid::regclass::text AS on_table, CASE WHEN contype IN ('f', 'p') THEN '' ELSE conname END AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid IN (SELECT to_regclass(t) FROM unnest(${TABLES}::text[]) t) AND contype IN ('p', 'f', 'u', 'c') ORDER BY 1, 2, 3`],
        indexes: [...await tx`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = ANY(${TABLES}) AND indexname NOT LIKE '%\\_pkey' ORDER BY 1`],
      });
      const declared = await shape();
      expect([...new Set(declared.columns.map((c) => c.table_name))]).toEqual([...TABLES, 'session_settings']);
      expect(declared.columns.filter((c) => c.table_name === 'session_settings').map((c) => [c.column_name, c.data_type]))
        .toEqual([['enrollment_agreement_url', 'text'], ['enrollment_agreement_version', 'date']]);

      const [org, otherOrg, athlete, staff] = Array.from({ length: 4 }, () => crypto.randomUUID());
      for (const id of [org, otherOrg]) await tx`INSERT INTO organizations (id, name) VALUES (${id}, ${`mig0210 ${id}`})`;

      const refused = (run: (sp: any) => Promise<unknown>, constraint: string) => expect(tx.savepoint(run)).rejects.toMatchObject({ constraint_name: constraint });
      const rules = async () => {
        for (const id of [athlete, staff]) {
          await tx`INSERT INTO users (id, username, password, first_name, last_name, full_name) VALUES (${id}, ${`mig0210_${id}`}, 'x', 'A', 'B', 'A B')`;
        }
        const customer = (organization: string, email: string, stripeId: string) => (q: any) =>
          q`INSERT INTO billing_customers (organization_id, email, stripe_customer_id) VALUES (${organization}, ${email}, ${stripeId})`;
        await customer(org, 'a@example.com', 'cus_1')(tx);
        await customer(otherOrg, 'a@example.com', 'cus_2')(tx);
        await refused(customer(org, 'a@example.com', 'cus_3'), 'billing_customers_org_email_unique');
        await refused(customer(org, 'b@example.com', 'cus_1'), 'billing_customers_stripe_customer_id_unique');
        await refused(customer(org, 'B@example.com', 'cus_3'), 'billing_customers_email_lower');

        const offer = (over: Record<string, unknown> = {}) => (q: any) => q`INSERT INTO billing_offers ${q({
          organization_id: org, kind: 'subscription', source: 'staff', athlete_id: athlete, stripe_price_id: 'price_1', expires_at: new Date(), created_by: staff, withdrawn_by: staff, ...over,
        })} RETURNING id, status, link_version`;
        const [open] = await offer()(tx);
        expect(open).toMatchObject({ status: 'open', link_version: 1 });
        // One open plan offer from staff per athlete and organization; anything else may be there beside it
        await refused(offer(), 'billing_offers_one_open_plan_uniq');
        for (const over of [{ kind: 'one_time' }, { kind: 'one_time' }, { source: 'website' }, { status: 'completed' }, { status: 'withdrawn' }, { organization_id: otherOrg }, { athlete_id: null }, { athlete_id: null }]) {
          await offer(over)(tx);
        }
        await refused(offer({ kind: 'monthly' }), 'billing_offers_kind_valid');
        await refused(offer({ source: 'parent' }), 'billing_offers_source_valid');
        await refused(offer({ status: 'paid' }), 'billing_offers_status_valid');
        await refused(offer({ athlete_id: null, browser_secret_hash: 'x' }), 'billing_offers_browser_secret_expires');

        const subscription = (stripeId: string, over: Record<string, unknown> = {}) => (q: any) => q`INSERT INTO billing_subscriptions ${q({
          organization_id: org, athlete_id: athlete, payer_user_id: athlete, matched_by: staff, offer_id: open.id, stripe_subscription_id: stripeId, stripe_customer_id: 'cus_1', stripe_price_id: 'price_1',
          stripe_product_id: 'prod_1', plan_name: 'Plan', unit_amount: 100, currency: 'usd', interval: 'month', interval_count: 1, status: 'active', started_at: new Date(), source: 'checkout', synced_at: new Date(), ...over,
        })}`;
        await subscription('sub_1')(tx);
        await subscription('sub_2')(tx); // Stripe can hold two for one athlete
        await refused(subscription('sub_1', { organization_id: otherOrg }), 'billing_subscriptions_stripe_subscription_id_unique');
        for (const status of ['trialing', 'past_due', 'unpaid', 'paused', 'canceled', 'incomplete', 'incomplete_expired']) await subscription(`sub_${status}`, { status })(tx);
        await refused(subscription('sub_3', { status: 'ended' }), 'billing_subscriptions_status_valid');
        await refused(subscription('sub_3', { source: 'staff' }), 'billing_subscriptions_source_valid');
        await refused(subscription('sub_3', { interval: 'fortnight' }), 'billing_subscriptions_interval_valid');

        // A deleted athlete, payer, staff member or offer must not take the record of a subscription along
        await tx`DELETE FROM users WHERE id IN (${athlete}, ${staff})`;
        await tx`DELETE FROM billing_offers WHERE id = ${open.id}`;
        expect([...await tx`SELECT organization_id, athlete_id, payer_user_id, matched_by, offer_id FROM billing_subscriptions WHERE stripe_subscription_id = 'sub_1'`])
          .toEqual([{ organization_id: org, athlete_id: null, payer_user_id: null, matched_by: null, offer_id: null }]);
        expect([...await tx`SELECT DISTINCT athlete_id, created_by, withdrawn_by FROM billing_offers WHERE organization_id = ${org}`]).toEqual([{ athlete_id: null, created_by: null, withdrawn_by: null }]);
      };
      await rules();
      await tx`INSERT INTO session_settings (organization_id, enrollment_agreement_version) VALUES (${org}, '2027-01-05')`;

      await tx`CREATE TABLE IF NOT EXISTS manual_migrations (id SERIAL PRIMARY KEY, migration_name TEXT NOT NULL UNIQUE, applied_at TIMESTAMP DEFAULT NOW() NOT NULL)`;
      await tx`INSERT INTO manual_migrations (migration_name) VALUES (${NAME}) ON CONFLICT DO NOTHING`;
      await tx.unsafe(read(`${NAME}_down.sql`));
      expect(await shape()).toEqual({ columns: [], constraints: [], indexes: [] });
      expect(await tx`SELECT 1 FROM session_settings WHERE organization_id = ${org}`).toHaveLength(1);
      expect(await tx`SELECT 1 FROM manual_migrations WHERE migration_name = ${NAME}`).toHaveLength(0);

      await tx.unsafe(read(`${NAME}.sql`));
      await tx.unsafe(read(`${NAME}.sql`));
      expect(await shape()).toEqual(declared);
      await rules();

      await tx`DELETE FROM organizations WHERE id IN (${org}, ${otherOrg})`;
      for (const table of TABLES) expect(await tx`SELECT 1 FROM ${tx(table)} WHERE organization_id IN (${org}, ${otherOrg})`).toHaveLength(0);
      throw ROLLBACK;
    }).catch((e: unknown) => { if (e !== ROLLBACK) throw e; });
  });
});
