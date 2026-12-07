/**
 * Delete kinogram objects that no form review owns (AM-FEAT-035). Every row-delete path removes its object after the
 * commit, best effort; this catches the rest (a failed bucket call, a cascade delete, a down migration).
 *
 * Lists form-reviews/ in the bucket and compares with athlete_form_reviews rows that have has_image. Dry run by default.
 * Run it when no upload is in flight: an upload writes the object a moment before it marks the row.
 *
 * Usage:
 *   npm run media:sweep-orphans              # list the orphans
 *   npm run media:sweep-orphans -- --apply   # delete them
 * Needs DATABASE_URL and the BUCKET_* variables.
 */

import { eq } from 'drizzle-orm';
import { db } from '../packages/api/db';
import { athleteFormReviews } from '../packages/shared/schema';
import {
  deleteObjects, FORM_REVIEW_IMAGE_PREFIX, isMediaStorageConfigured, listObjectKeys, orphanFormReviewImageKeys,
} from '../packages/api/services/media-storage';

async function main() {
  if (!isMediaStorageConfigured()) throw new Error('Set BUCKET_ENDPOINT, BUCKET_NAME, BUCKET_ACCESS_KEY_ID and BUCKET_SECRET_ACCESS_KEY');
  const apply = process.argv.includes('--apply');
  const keys = await listObjectKeys(FORM_REVIEW_IMAGE_PREFIX);
  const rows = await db.select({ id: athleteFormReviews.id, organizationId: athleteFormReviews.organizationId })
    .from(athleteFormReviews).where(eq(athleteFormReviews.hasImage, true));
  const orphans = orphanFormReviewImageKeys(keys, rows);
  console.log(`${keys.length} object(s) under ${FORM_REVIEW_IMAGE_PREFIX}, ${orphans.length} orphan(s)`);
  for (const k of orphans) console.log(`  ${k}`);
  if (!apply) {
    if (orphans.length > 0) console.log('Dry run: nothing deleted. Re-run with --apply to delete.');
    return;
  }
  const failed = await deleteObjects(orphans);
  console.log(`Deleted ${orphans.length - failed}, failed ${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
