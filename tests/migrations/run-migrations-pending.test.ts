/**
 * scripts/run-migrations.js must apply a pending drizzle migration, or fail, but never record it as applied unrun.
 *
 * Each case runs the real script, from a copy of the project's drizzle folder plus one extra migration, against its
 * own database, which the test creates on the test server and drops afterwards.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const JOURNAL = 'drizzle/migrations/meta/_journal.json';
const journal = JSON.parse(fs.readFileSync(path.join(root, JOURNAL), 'utf-8'));
const whens: number[] = journal.entries.map((e: { when: number }) => e.when);
const last = whens[whens.length - 1];
/** Applied for real in these tests: the full set cannot be replayed on an empty database (0005 needs a later constraint) */
const REPLAYED = journal.entries.slice(0, 3);
const lastReplayed = REPLAYED[REPLAYED.length - 1].when;

const dbUrl = process.env.DATABASE_URL || '';
// The runner only connects without SSL when the URL says localhost
const isDisposableTestDb = process.env.NODE_ENV === 'test' && /@localhost[:/]/.test(dbUrl);

it('the drizzle journal is in strictly increasing order (drizzle skips an entry older than the newest applied one)', () => {
  expect(whens).toEqual([...new Set(whens)].sort((a, b) => a - b));
});

describe.skipIf(!isDisposableTestDb)('run-migrations.js with a pending migration', () => {
  let admin: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let name: string;
  let url: string;
  let dir: string;

  beforeEach(async () => {
    const target = new URL(dbUrl);
    name = `${target.pathname.slice(1)}_runner_${process.pid}`;
    target.pathname = `/${name}`;
    url = target.toString();
    admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    sql = postgres(url, { max: 1, onnotice: () => {} });

    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-migrations-'));
    fs.cpSync(path.join(root, 'drizzle'), path.join(dir, 'drizzle'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.copyFileSync(path.join(root, 'scripts/run-migrations.js'), path.join(dir, 'scripts/run-migrations.js'));
    fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  });

  afterEach(async () => {
    await sql?.end();
    await admin?.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin?.end();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = () => {
    const r = spawnSync('node', ['scripts/run-migrations.js'], {
      cwd: dir,
      env: { ...process.env, DATABASE_URL: url, NODE_ENV: 'production' },
      encoding: 'utf-8',
      timeout: 60_000,
    });
    return { status: r.status, output: r.stdout + r.stderr };
  };
  const writeJournal = (entries: unknown[]) =>
    fs.writeFileSync(path.join(dir, JOURNAL), JSON.stringify({ ...journal, entries }));
  const addMigration = (entries: unknown[], when: number) => {
    fs.writeFileSync(path.join(dir, 'drizzle/migrations/0099_pending.sql'), 'CREATE TABLE pending_probe (id integer);');
    writeJournal([...entries, { idx: entries.length, version: '7', when, tag: '0099_pending', breakpoints: true }]);
  };
  const probeExists = async () => (await sql`SELECT to_regclass('public.pending_probe') AS t`)[0].t !== null;
  const tracked = async () =>
    [...(await sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`)].map((r) => ({ ...r }));

  it('applies it on a database that was built by the migrations (tracked by content hash)', async () => {
    writeJournal(REPLAYED);
    expect(run().status).toBe(0);
    const before = await tracked();
    expect(before.map((r) => Number(r.created_at))).toEqual(REPLAYED.map((e: { when: number }) => e.when));

    addMigration(REPLAYED, lastReplayed + 1);
    const second = run();
    expect(second.status, second.output).toBe(0);
    expect(await probeExists()).toBe(true);
    // One new row: nothing was run or recorded a second time
    expect((await tracked()).slice(0, -1)).toEqual(before);

    expect(run().status).toBe(0);
    expect(await tracked()).toHaveLength(before.length + 1);
  });

  it('changes nothing on a database tracked by migration name with later ones by hash (production), then applies it', async () => {
    // Schema from db:push, first run with tracking empty: the names are recorded and no migration is run
    await sql`CREATE TABLE users (id varchar PRIMARY KEY)`;
    expect(run().status).toBe(0);
    // The later migrations were applied by drizzle, from a file that has been edited since (0005)
    await sql`UPDATE drizzle.__drizzle_migrations SET hash = md5(hash) WHERE created_at >= ${whens[3]}`;
    // A migration that was later removed from the repository (0005_flashy_ulik)
    await sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('removed', 1764372246603)`;
    const before = await tracked();

    const second = run();
    expect(second.status, second.output).toBe(0);
    expect(await tracked()).toEqual(before);

    addMigration(journal.entries, last + 1);
    expect(run().status).toBe(0);
    expect(await probeExists()).toBe(true);
    expect((await tracked()).slice(0, -1)).toEqual(before);
  });

  it.each([
    ['older than the newest applied one', last - 1],
    ['with the same timestamp as another one', last],
  ])('fails, naming the migration, when it is %s', async (_case, when) => {
    await sql`CREATE TABLE users (id varchar PRIMARY KEY)`;
    expect(run().status).toBe(0);
    const before = await tracked();
    addMigration(journal.entries, when);
    const second = run();
    expect(second.status).toBe(1);
    expect(second.output).toContain('would skip: 0099_pending.');
    expect(await probeExists()).toBe(false);
    expect(await tracked()).toEqual(before);
  });

  it('fails instead of marking everything as applied when the first migration is not recorded', async () => {
    await sql`CREATE TABLE users (id varchar PRIMARY KEY)`;
    expect(run().status).toBe(0);
    await sql`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${whens[0]}`;
    const second = run();
    expect(second.status).toBe(1);
    expect(second.output).toContain(`would skip: ${journal.entries[0].tag}.`);
    expect(await tracked()).toHaveLength(whens.length - 1);
  });
}, 120_000);
