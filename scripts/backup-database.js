#!/usr/bin/env node

/**
 * Pre-deploy database backup.
 *
 * Creates a Railway volume backup of the database service and waits until Railway lists it. Any failure exits
 * non-zero, so the deploy stops before migrations. Restore: docs/database-migration-rollback.md.
 *
 * Manual backups never expire on Railway, so this also deletes its own (`deploy-*`) backups older than 30 days.
 */

import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const RETENTION_DAYS = 30;
const PREFIX = 'deploy-';

const railwayCli = (args) => execFileSync('railway', args, { encoding: 'utf-8', timeout: 120_000 });

export async function backupDatabase({
  env = process.env,
  railway = railwayCli,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => new Date(),
  attempts = 60,
} = {}) {
  for (const key of ['RAILWAY_PROJECT_ID', 'RAILWAY_ENVIRONMENT', 'RAILWAY_DB_SERVICE', 'BACKUP_NAME']) {
    if (!env[key]) throw new Error(`${key} is not set`);
  }
  const name = env.BACKUP_NAME;
  if (!name.startsWith(PREFIX)) throw new Error(`BACKUP_NAME must start with "${PREFIX}"`);
  const target = ['-p', env.RAILWAY_PROJECT_ID, '-e', env.RAILWAY_ENVIRONMENT, '-s', env.RAILWAY_DB_SERVICE, '--json'];
  const backup = (verb, ...args) => railway(['postgres', 'pitr', 'backup', verb, ...args, ...target]);

  backup('create', '--name', name);

  let backups;
  for (let attempt = 1; ; attempt++) {
    backups = JSON.parse(backup('list'));
    // Creation is asynchronous; a listed snapshot with an external id is one Railway has taken
    if (backups.some((b) => b.name === name && b.externalId)) break;
    if (attempt >= attempts) throw new Error(`Backup "${name}" did not appear after ${attempts} checks`);
    await sleep(5000);
  }
  console.log(`✅ Database backup "${name}" created`);

  const cutoff = now().getTime() - RETENTION_DAYS * 86_400_000;
  const expired = backups.filter((b) => b.name.startsWith(PREFIX) && Date.parse(b.createdAt) < cutoff).map((b) => b.id);
  if (expired.length === 0) return;
  try {
    backup('delete', ...expired, '--yes');
    console.log(`🗑️  Deleted ${expired.length} deploy backup(s) older than ${RETENTION_DAYS} days`);
  } catch (error) {
    // The new backup exists, so the deploy may go on; the next deploy retries the cleanup
    console.log(`::warning::Could not delete old deploy backups: ${error.message}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  backupDatabase().catch((error) => {
    console.error(`❌ Database backup failed: ${error.message}`);
    process.exit(1);
  });
}
