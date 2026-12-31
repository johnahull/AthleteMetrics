/**
 * Look for data that privacy deletions (COPPA) completed by older versions left behind, and with --apply delete what is left on
 * accounts that were already emptied. For each completed request it finds every account of the athlete (accountCluster) and runs
 * the deletion that the application uses now (deleteAccountData):
 *   - An account of the athlete was never emptied: nothing is changed, also not with --apply. Make a new request for the athlete;
 *     a site admin checks the accounts and processes it ("Privacy deletion of an athlete with several accounts" in docs/DEPLOYMENT.md).
 *   - All accounts were emptied, but data is left: --apply deletes it, in one transaction per request, with a new audit entry.
 *   - The accounts cannot be told, or may be two people: a person must look first.
 * The dry run does the deletion in a transaction that is always rolled back, so its counts are the real ones. It locks the rows of
 * one athlete at a time for a moment.
 *
 * Refund notes of evaluations hold only the address of the family and can be about a sibling, so they are neither counted nor deleted.
 * Images in the bucket are counted, never touched: run `npm run media:sweep-orphans` afterwards. No email is sent.
 *
 * It cannot find:
 *   - a join request that was linked to an existing athlete without an audit record of it;
 *   - accounts that only an unreadable or removed audit record joins (an unreadable one that names the account is reported);
 *   - the accounts of a request whose account was permanently deleted and whose audit entry is gone (reported, without the account);
 *   - whose global identity it was, once the link was deleted. Identities without any account are counted, to be checked by hand.
 *
 * A request that fails is reported and the others are still checked; the script then exits with 1.
 * Prints the database host and name, request and account ids, and counts: no user, password, names or emails.
 *
 * Usage, with the code of the release that is deployed on that database:
 *   1. DATABASE_URL="..." npx tsx scripts/recheck-past-privacy-deletions.ts                  # dry run (default)
 *   2. Review the result and back up the database: deleted rows come back only from a backup.
 *   3. DATABASE_URL="..." npx tsx scripts/recheck-past-privacy-deletions.ts --apply=<host:port>/<database name>
 *      The dry run prints that value. The name alone is refused, because it can be the same on every host.
 */

import { pathToFileURL } from 'url';
import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { db } from '../packages/api/db';
import { AccountReviewError, accountCluster, joinProblem } from '../packages/api/services/athlete-identity-data';
import { coppaDeletionService, type DeletionRequest } from '../packages/api/services/coppa-deletion-service';
import { dataDeletionRequests, parentalConsents, users } from '../packages/shared/schema';
import { describeError } from './clean-orphan-rows';

const ROLLBACK = new Error('rollback');

export interface Recheck {
  accountIds: string[];
  /** Accounts that no deletion has emptied */
  surviving: string[];
  /** What is left on all the accounts, as "category (count)" */
  left: string[];
  images: number;
  changed: boolean;
  /** Why a person must look first */
  problem?: string;
}

export async function recheckRequest(request: DeletionRequest, apply: boolean): Promise<Recheck> {
  const result: Recheck = { accountIds: [], surviving: [], left: [], images: 0, changed: false };
  try {
    const athleteId = await coppaDeletionService.athleteOf(request);
    const accounts = await accountCluster(db, athleteId);
    const accountIds = accounts.map((account) => account.id);
    const surviving = accounts.filter((account) => !account.alreadyDeleted).map((account) => account.id);
    Object.assign(result, { accountIds, surviving, problem: joinProblem(accounts) });
    if (result.problem) return result;

    await db.transaction(async (tx) => {
      await coppaDeletionService.lockAccounts(tx, accountIds);
      const locked = await accountCluster(tx, athleteId);
      const same = locked.map((a) => `${a.id} ${a.alreadyDeleted}`).join() === accounts.map((a) => `${a.id} ${a.alreadyDeleted}`).join();
      if (!same) throw new AccountReviewError('The accounts changed while the script ran. Run it again.');
      // Older versions did not clear these two on the account
      const fields = await tx.$count(users, and(inArray(users.id, accountIds), or(isNotNull(users.gender), isNotNull(users.graduationYear))));
      const emptied = accountIds.filter((id) => !surviving.includes(id));
      const openConsents = await tx.$count(parentalConsents, and(inArray(parentalConsents.athleteUserId, emptied), inArray(parentalConsents.status, ['pending', 'confirmed'])));
      const { deletedCategories, imageKeys } = await coppaDeletionService.deleteAccountData(tx, accountIds, { requestId: request.id, processedBy: null, refundNotes: false });
      result.images = imageKeys.length;
      result.left = [
        ...deletedCategories.filter((category) => category !== 'user_pii_cleared' && !category.includes('retained')), // these two are always there
        ...(fields > 0 ? [`gender or graduation year (${fields})`] : []),
        ...(openConsents > 0 ? [`open parental consents (${openConsents})`] : []), // ended, not deleted
      ];
      if (!apply || surviving.length > 0 || result.left.length === 0) throw ROLLBACK;
    });
    result.changed = true;
  } catch (error) {
    if (error instanceof AccountReviewError) result.problem = error.message;
    else if (error !== ROLLBACK) throw error;
  }
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.length > 0;
  const confirmed = args.length === 1 ? /^--apply=(.+)$/.exec(args[0])?.[1] : undefined;
  if (apply && !confirmed) throw new Error('The only option is --apply=<host:port>/<database name>');
  const [{ name }] = await db.execute(sql`SELECT current_database() AS name`) as unknown as Array<{ name: string }>;
  const target = `${new URL(process.env.DATABASE_URL!).host}/${name}`;
  console.log(`Database ${target}`);
  if (apply && confirmed !== target) throw new Error(`--apply names another database; to change this one use --apply=${target}`);

  const requests = await db.select().from(dataDeletionRequests).where(eq(dataDeletionRequests.status, 'completed')).orderBy(dataDeletionRequests.processedAt);
  const seen = new Set<string>();
  const totals = { 'need a new request': 0, 'emptied, but data is left': 0, 'need a person': 0, failed: 0 };
  for (const request of requests) {
    if (request.athleteUserId && seen.has(request.athleteUserId)) continue; // an earlier request covered all its accounts
    const checked = await recheckRequest(request, apply).catch((error) => {
      console.error(`\nRequest ${request.id} failed: ${describeError(error)}`);
      totals.failed++;
    });
    if (!checked) continue;
    const { accountIds, surviving, left, images, changed, problem } = checked;
    for (const id of accountIds) seen.add(id);
    if (!problem && surviving.length === 0 && left.length === 0) continue;
    totals[problem ? 'need a person' : surviving.length > 0 ? 'need a new request' : 'emptied, but data is left']++;
    console.log(`\nRequest ${request.id}, completed ${request.processedAt?.toISOString().slice(0, 10) ?? 'on an unknown date'}`);
    if (accountIds.length > 0) console.log(`  Accounts: ${accountIds.join(', ')}`);
    if (problem) console.log(`  Needs a person: ${problem}`);
    else if (surviving.length > 0) console.log(`  Never emptied: ${surviving.join(', ')}. Not changed: make a new deletion request for this athlete.`);
    if (left.length > 0) console.log(`  ${changed ? 'Deleted' : 'Left'}: ${left.join(', ')}`);
    if (images > 0) console.log(`  Images in the bucket: ${images}`);
  }

  const [{ n }] = await db.execute(sql`SELECT count(*)::int AS n FROM global_athletes g WHERE g.canonical_full_name <> '[Deleted]'
    AND NOT EXISTS (SELECT 1 FROM user_global_athlete_links l WHERE l.global_athlete_id = g.id)
    AND NOT EXISTS (SELECT 1 FROM measurements m WHERE m.global_athlete_id = g.id)`) as unknown as Array<{ n: number }>;
  console.log(`\nChecked ${requests.length} completed requests.`, totals);
  console.log(`Global identities without any account or result, to check by hand: ${n}`);
  console.log('Not found by this script: see the list at the top of the file.');
  if (!apply) console.log(`Dry run: nothing changed. Back up the database, then re-run with --apply=${target}.`);
  return totals.failed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((failed) => process.exit(failed > 0 ? 1 : 0)).catch((err) => {
    console.error(describeError(err));
    process.exit(1);
  });
}
