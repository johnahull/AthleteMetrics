/**
 * Private S3-compatible bucket for form-review kinograms (AM-FEAT-035). Objects are served only through auth-checked API
 * routes, never by a bucket URL. When the BUCKET_* variables are not all set, storage is "not configured": uploads are
 * refused (503) and reads find nothing; everything else works.
 */

import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Readable } from "stream";
import { athleteFormReviews } from "@shared/schema";

export const FORM_REVIEW_IMAGE_PREFIX = "form-reviews/";

export function isMediaStorageConfigured(): boolean {
  const e = process.env;
  return Boolean(e.BUCKET_ENDPOINT && e.BUCKET_NAME && e.BUCKET_ACCESS_KEY_ID && e.BUCKET_SECRET_ACCESS_KEY);
}

let client: S3Client | null = null;
function s3(): S3Client {
  if (!isMediaStorageConfigured()) throw new Error("Image storage is not configured");
  client ??= new S3Client({
    endpoint: process.env.BUCKET_ENDPOINT,
    region: process.env.BUCKET_REGION || "auto",
    forcePathStyle: true,
    // Bounded: an upload holds a row lock and a pooled DB connection while it talks to the bucket
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 15_000 },
    credentials: { accessKeyId: process.env.BUCKET_ACCESS_KEY_ID!, secretAccessKey: process.env.BUCKET_SECRET_ACCESS_KEY! },
  });
  return client;
}
const bucket = () => process.env.BUCKET_NAME!;

export const formReviewImageKey = (organizationId: string, reviewId: string) => `${FORM_REVIEW_IMAGE_PREFIX}${organizationId}/${reviewId}.jpg`;

/** `.returning(formReviewImageColumns)` on a delete of athlete_form_reviews gives what formReviewImageKeys needs */
export const formReviewImageColumns = {
  id: athleteFormReviews.id,
  organizationId: athleteFormReviews.organizationId,
  hasImage: athleteFormReviews.hasImage,
};

/** Keys of the deleted / to-be-deleted rows that had an image (pass the rows a delete `.returning()` gave) */
export const formReviewImageKeys = (rows: { id: string; organizationId: string; hasImage: boolean }[]) =>
  rows.filter((r) => r.hasImage).map((r) => formReviewImageKey(r.organizationId, r.id));

/** Listed bucket keys that no review with an image owns (the orphan sweep deletes these). rows: reviews with has_image. */
export function orphanFormReviewImageKeys(keys: string[], rows: { id: string; organizationId: string }[]): string[] {
  const owned = new Set(rows.map((r) => formReviewImageKey(r.organizationId, r.id)));
  return keys.filter((k) => !owned.has(k));
}

export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType }));
}

/** The object's bytes as a stream, or null when it does not exist (or storage is not configured) */
export async function getObjectStream(key: string): Promise<Readable | null> {
  if (!isMediaStorageConfigured()) return null;
  try {
    const out = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
    return (out.Body as Readable | undefined) ?? null;
  } catch (error: any) {
    if (error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

/** Best effort, never throws: called after a row delete has committed. Returns how many keys failed (logged). */
export async function deleteObjects(keys: string[]): Promise<number> {
  if (keys.length === 0) return 0;
  if (!isMediaStorageConfigured()) {
    console.error(`[media-storage] not configured; ${keys.length} object(s) left for the orphan sweep`);
    return keys.length;
  }
  let failed = 0;
  for (let i = 0; i < keys.length; i += 1000) { // S3 DeleteObjects takes at most 1000 keys
    const chunk = keys.slice(i, i + 1000);
    try {
      const out = await s3().send(new DeleteObjectsCommand({ Bucket: bucket(), Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true } }));
      for (const e of out.Errors ?? []) console.error(`[media-storage] delete failed: ${e.Key}: ${e.Code} ${e.Message}`);
      failed += out.Errors?.length ?? 0;
    } catch (error) {
      console.error(`[media-storage] delete of ${chunk.length} object(s) failed`, error);
      failed += chunk.length;
    }
  }
  return failed;
}

export async function listObjectKeys(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const out = await s3().send(new ListObjectsV2Command({ Bucket: bucket(), Prefix: prefix, ContinuationToken: token }));
    for (const o of out.Contents ?? []) if (o.Key) keys.push(o.Key);
    token = out.IsTruncated ? out.NextContinuationToken : undefined;
  } while (token);
  return keys;
}
