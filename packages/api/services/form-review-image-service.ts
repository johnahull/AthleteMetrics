/**
 * Kinogram storage (AM-FEAT-035) and review removal, shared by the REST routes and the MCP tools (AM-FEAT-037).
 * Callers do the permission checks; these functions trust the row they are given.
 */

import sharp from "sharp";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { athleteFormReviews } from "@shared/schema";
import { notifyAthlete } from "./athlete-form-review-service";
import { deleteObjects, formReviewImageColumns, formReviewImageKey, formReviewImageKeys, putObject } from "./media-storage";

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const REAL_FORMATS = new Set(["jpeg", "png", "webp"]);
const KINOGRAM_MAX_SIDE = 2400;

/**
 * Decode and re-encode as JPEG. rotate() applies the EXIF orientation; the output carries no metadata, so EXIF (GPS,
 * camera, time) is stripped. Throws when the bytes are not a decodable image.
 */
const reencodeKinogram = (input: Buffer) => sharp(input, { limitInputPixels: 40_000_000, failOn: "error" })
  .rotate()
  .resize({ width: KINOGRAM_MAX_SIDE, height: KINOGRAM_MAX_SIDE, fit: "inside", withoutEnlargement: true })
  .jpeg({ quality: 85 })
  .toBuffer();

export async function storeKinogram(
  review: { id: string; organizationId: string; athleteId: string },
  file: { buffer: Buffer; mimetype: string },
  actorId: string,
): Promise<"stored" | "not_an_image" | "gone"> {
  if (!IMAGE_TYPES.has(file.mimetype)) return "not_an_image";

  let jpeg: Buffer;
  try {
    // The decoder decides by the bytes, so check the real format too (an SVG or GIF can claim image/png)
    const format = (await sharp(file.buffer, { limitInputPixels: 40_000_000 }).metadata()).format;
    if (!format || !REAL_FORMATS.has(format)) return "not_an_image";
    jpeg = await reencodeKinogram(file.buffer);
  } catch {
    return "not_an_image";
  }

  // Replace = overwrite the same key. The put and the mark run under the row lock, so a concurrent image removal
  // (same lock) cannot leave the row claiming an image whose object was just deleted.
  const key = formReviewImageKey(review.organizationId, review.id);
  const marked = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ id: athleteFormReviews.id, hasImage: athleteFormReviews.hasImage, videoId: athleteFormReviews.videoId })
      .from(athleteFormReviews).where(eq(athleteFormReviews.id, review.id)).for("update");
    if (!locked) return null; // deleted by someone else meanwhile
    await putObject(key, jpeg, "image/jpeg");
    try {
      await tx.update(athleteFormReviews).set({ hasImage: true, updatedAt: new Date() }).where(eq(athleteFormReviews.id, review.id));
    } catch (error) {
      if (!locked.hasImage) await deleteObjects([key]);
      throw error;
    }
    // The first image of an image-only review is when that review is complete: announce it now (create did not)
    return { firstOfImageOnly: !locked.hasImage && locked.videoId === null };
  });
  if (!marked) {
    await deleteObjects([key]);
    return "gone";
  }
  // Best effort: the image is stored, so a notification failure must not turn the upload into an error
  if (marked.firstOfImageOnly) await notifyAthlete(review.athleteId, review.organizationId, actorId).catch((error) => console.error("notify after kinogram upload failed:", error));
  return "stored";
}

/** Delete the row, then its image object */
export async function deleteFormReview(reviewId: string): Promise<void> {
  const deleted = await db.delete(athleteFormReviews).where(eq(athleteFormReviews.id, reviewId)).returning(formReviewImageColumns);
  await deleteObjects(formReviewImageKeys(deleted));
}
