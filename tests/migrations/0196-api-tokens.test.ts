/**
 * Migration 0196: api_tokens table + organizations MCP columns (AM-FEAT-036). CI builds its DB with db:push, so the
 * static tests prove the SQL matches the Drizzle definitions; the live test runs the up/down pair in a rolled-back
 * transaction, only on a disposable test DB.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { apiTokens } from '../../packages/shared/schema/tables/api-tokens';
import { organizations } from '../../packages/shared/schema/tables/core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../migrations', f), 'utf-8');
const NAME = '0196_add_api_tokens';
const UP = read(`${NAME}.sql`);
const DOWN = read(`${NAME}_down.sql`);

const dbUrl = process.env.DATABASE_URL || '';
const isDisposableTestDb =
  process.env.NODE_ENV === 'test' && (/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) || process.env.CI === 'true');

const listOf = (sql: string) => {
  const start = sql.indexOf('ADD CONSTRAINT audit_logs_action_valid');
  const body = sql.slice(start, sql.indexOf('))', start));
  return [...body.replace(/--.*$/gm, '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
};
const MCP_ACTIONS = ['org_mcp_enabled', 'org_mcp_disabled', 'mcp_tool_call', 'api_token_created', 'api_token_revoked'];

describe('Migration 0196: audit actions', () => {
  const previous = listOf(read('0183_add_ai_prompt_overrides.sql'));
  it('the up list is the 0183 list plus the MCP actions; the down list is exactly 0183 (NOT VALID)', () => {
    expect(previous.length).toBeGreaterThan(100);
    expect(listOf(UP)).toEqual([...previous, ...MCP_ACTIONS]);
    expect(listOf(DOWN)).toEqual(previous);
    expect(DOWN.match(/\)\) NOT VALID;/g)).toHaveLength(1);
  });
});

describe('Migration 0196: static analysis', () => {
  it('is idempotent, runs no BEGIN/COMMIT, and down drops the table and columns and forgets the tracking row', () => {
    expect(UP).toMatch(/CREATE TABLE IF NOT EXISTS api_tokens/);
    expect(UP).toMatch(/CREATE INDEX IF NOT EXISTS api_tokens_user_idx/);
    expect(UP.match(/ADD COLUMN IF NOT EXISTS mcp_/g)).toHaveLength(3);
    expect(DOWN).toMatch(/DROP TABLE IF EXISTS api_tokens/);
    expect(DOWN.match(/DROP COLUMN IF EXISTS mcp_/g)).toHaveLength(3);
    expect(DOWN).toContain("to_regclass('manual_migrations')");
    expect(DOWN).toMatch(new RegExp(`DELETE FROM manual_migrations WHERE migration_name = '${NAME}'`));
    for (const sql of [UP, DOWN]) expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT);/m);
  });

  it('matches the Drizzle definitions: cascade on user, unique hash, defaults', () => {
    const cfg = getTableConfig(apiTokens);
    const col = (n: string) => cfg.columns.find((c) => c.name === n)!;
    expect(cfg.foreignKeys.find((f) => f.reference().columns[0].name === 'user_id')!.onDelete).toBe('cascade');
    expect(UP).toMatch(/user_id VARCHAR\(36\) NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/);
    expect(UP).toMatch(/CONSTRAINT api_tokens_token_hash_unique UNIQUE \(token_hash\)/);
    expect(col('token_hash').isUnique).toBe(true);
    expect(col('expires_at').notNull).toBe(true);
    expect(col('revoked_at').notNull).toBe(false);
    expect(col('scope').default).toBe('read');
    expect(cfg.indexes.map((i) => i.config.name)).toEqual(['api_tokens_user_idx']);

    const org = getTableConfig(organizations).columns;
    expect(org.find((c) => c.name === 'mcp_enabled')).toMatchObject({ notNull: true, default: false });
    expect(org.find((c) => c.name === 'mcp_notice_accepted_by')!.notNull).toBe(false);
    expect(org.find((c) => c.name === 'mcp_notice_accepted_at')!.notNull).toBe(false);
  });
});

describe.skipIf(!isDisposableTestDb)('Migration 0196: against a disposable DB (rolled back)', () => {
  let sql: ReturnType<typeof postgres>;
  beforeAll(() => {
    sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (sql) await sql.end();
  });

  const tokenColumns = async (tx: any) =>
    (await tx`SELECT column_name FROM information_schema.columns WHERE table_name = 'api_tokens' ORDER BY ordinal_position`).map((r: any) => r.column_name);
  const orgColumns = async (tx: any) =>
    (await tx`SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations' AND column_name LIKE 'mcp_%' ORDER BY column_name`).map((r: any) => r.column_name);

  it('up is re-runnable; down drops everything; up again works', async () => {
    const ROLLBACK = new Error('rollback');
    try {
      await sql.begin(async (tx: any) => {
        await tx.unsafe(DOWN);
        expect(await tokenColumns(tx)).toEqual([]);
        expect(await orgColumns(tx)).toEqual([]);
        await tx.unsafe(UP);
        await tx.unsafe(UP);
        expect(await tokenColumns(tx)).toEqual([
          'id', 'user_id', 'name', 'token_hash', 'token_prefix', 'scope', 'last_used_at', 'expires_at', 'revoked_at', 'created_at',
        ]);
        expect(await orgColumns(tx)).toEqual(['mcp_enabled', 'mcp_notice_accepted_at', 'mcp_notice_accepted_by']);
        await tx.unsafe(DOWN);
        expect(await tokenColumns(tx)).toEqual([]);
        await tx.unsafe(UP);
        expect((await tokenColumns(tx)).length).toBe(10);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
  });
});
