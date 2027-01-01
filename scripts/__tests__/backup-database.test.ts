import { describe, it, expect } from 'vitest';
import { backupDatabase } from '../backup-database.js';

const env = {
  RAILWAY_PROJECT_ID: 'proj',
  RAILWAY_ENVIRONMENT: 'production',
  RAILWAY_DB_SERVICE: 'production-db',
  BACKUP_NAME: 'deploy-abc-1',
};
const NOW = new Date('2026-12-31T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const entry = (id: string, name: string, age: number) => ({ id, name, createdAt: daysAgo(age), externalId: `vs_${id}` });

/** Fake Railway CLI: `lists` are returned one per `backup list` call, the last one repeating. */
function fakeRailway(lists: object[][]) {
  const calls: string[][] = [];
  let n = 0;
  const railway = (args: string[]) => {
    calls.push(args);
    if (args[3] === 'list') return JSON.stringify(lists[Math.min(n++, lists.length - 1)]);
    return '{}';
  };
  return { calls, railway, verbs: () => calls.map((c) => c[3]) };
}
const run = (fake: ReturnType<typeof fakeRailway>, extra: object = {}) =>
  backupDatabase({ env, railway: fake.railway, sleep: async () => {}, now: () => NOW, ...extra });

describe('backupDatabase', () => {
  it('creates a named backup of the database service and waits until it is listed', async () => {
    const fake = fakeRailway([[], [], [entry('n', 'deploy-abc-1', 0)]]);
    await run(fake);
    expect(fake.verbs()).toEqual(['create', 'list', 'list', 'list']);
    expect(fake.calls[0]).toEqual([
      'postgres', 'pitr', 'backup', 'create', '--name', 'deploy-abc-1',
      '-p', 'proj', '-e', 'production', '-s', 'production-db', '--json',
    ]);
  });

  it('fails when the backup never appears', async () => {
    const fake = fakeRailway([[entry('o', 'deploy-old', 1)]]);
    await expect(run(fake, { attempts: 3 })).rejects.toThrow(/did not appear/);
    expect(fake.verbs()).toEqual(['create', 'list', 'list', 'list']);
  });

  it('deletes only deploy backups older than 30 days', async () => {
    const fake = fakeRailway([[
      entry('new', 'deploy-abc-1', 0),
      entry('recent', 'deploy-recent', 29),
      entry('stale', 'deploy-stale', 31),
      entry('manual', 'pre-v0.39.0', 90),
    ]]);
    await run(fake);
    const del = fake.calls.find((c) => c[3] === 'delete');
    expect(del).toEqual(['postgres', 'pitr', 'backup', 'delete', 'stale', '--yes',
      '-p', 'proj', '-e', 'production', '-s', 'production-db', '--json']);
  });

  it('keeps the deploy going when only the cleanup fails', async () => {
    const fake = fakeRailway([[entry('new', 'deploy-abc-1', 0), entry('stale', 'deploy-stale', 31)]]);
    const railway = (args: string[]) => {
      if (args[3] === 'delete') throw new Error('nope');
      return fake.railway(args);
    };
    await expect(backupDatabase({ env, railway, sleep: async () => {}, now: () => NOW })).resolves.toBeUndefined();
  });

  it('refuses to run without its settings', async () => {
    const fake = fakeRailway([[]]);
    await expect(run(fake, { env: {} })).rejects.toThrow(/RAILWAY_PROJECT_ID/);
    expect(fake.calls).toEqual([]);
  });
});
