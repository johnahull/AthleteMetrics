# Sprint Form Reviews (AM-FEAT-028)

A coach posts a short YouTube video review for one athlete: what to look at, a focus cue and a drill. The athlete reads it on `/my-dashboard`. The video lives on YouTube; AthleteMetrics stores only the link and the coaching text.

## Who sees what

| Viewer | Read | Add | Edit | Delete |
|--------|------|-----|------|--------|
| The athlete (`user.id === athleteId`) | all their own | no | no | no |
| Coach of the review's organization | yes | yes | own only | own only |
| Org admin of that organization | yes | yes | own only | any |
| Site admin | yes | yes | own only | any |
| Parent, teammate, coach of another organization | 404 | 404 | 404 | 404 |

Roles are resolved with `getOrgRole(user, review.organizationId)`, never `session.user.role`. The athlete card only appears for sessions that carry an `athleteId` (same limit as the rest of `/my-dashboard`).

## Privacy and consent policy

- Adding a review requires the coach to confirm a **parent media release is on file** (`mediaReleaseConfirmed`, stored on the row, not editable afterwards).
- Post the video on YouTube as **unlisted**, **not made for kids**, **comments off**, and keep the athlete's **full name out of the YouTube title**.
- The athlete sees every review. Describe **technique only**: no injury, readiness, effort or attitude comments.
- Reviews are included in COPPA export / deletion and in profile merge; they cascade on athlete and organization delete.
- Thumbnails come from `i.ytimg.com` with `referrerPolicy="no-referrer"`; links open with `rel="noopener noreferrer"`.

## API

- `GET /api/athletes/:athleteId/form-reviews` returns `{ reviews, writableOrganizations }` (404 if the viewer may not see them)
- `POST /api/athletes/:athleteId/form-reviews` (201; 409 for a video already added; 400 for a bad link or an event of another organization)
- `PATCH /api/athlete-form-reviews/:id` (author only)
- `DELETE /api/athlete-form-reviews/:id`

The client sends a YouTube URL; the server derives the video id and stores a canonical `https://www.youtube.com/watch?v=<id>` link (`youtubeVideoId` in `packages/shared/athlete-form-reviews.ts`).

Notifications: adding a review notifies the athlete (push and email, quiet hours respected). Toggles `pushFormReviews` / `emailFormReviews` live in the notification preferences card.

## Kinogram storage (AM-FEAT-035)

A review may carry a kinogram (a sequence photo of one sprint) instead of, or as well as, a video. A review must keep at least one of the two: removing the video of a review with no image, or the image of a review with no video, is refused (400). To create an image-only review the client posts the review with `withImage: true` (no `videoUrl`), then uploads the image.

- `POST /api/athlete-form-reviews/:id/image` (multipart, field `file`, JPEG / PNG / WebP, at most `MAX_KINOGRAM_FILE_SIZE`, default 5 MB; upload rate limit; CSRF token header like every signed-in mutation). Any writer of the review's organization; everyone else 404. 413 for a file too large, 400 for a file that is not a usable image, 503 when storage is not configured. A re-upload replaces the image.
- `GET /api/athlete-form-reviews/:id/image` - same read gate as the list (the athlete, or a writer of the review's organization). `Content-Type: image/jpeg`, `Cache-Control: private, max-age=300`, `X-Content-Type-Options: nosniff`.
- `DELETE /api/athlete-form-reviews/:id/image` - any writer; refused when the review has no video ("Delete the review instead").

**Env:** `BUCKET_ENDPOINT`, `BUCKET_NAME`, `BUCKET_ACCESS_KEY_ID`, `BUCKET_SECRET_ACCESS_KEY` (all four, or storage is not configured and only upload is affected), `BUCKET_REGION` (default `auto`), `MAX_KINOGRAM_FILE_SIZE`. Code: `packages/api/services/media-storage.ts` (path-style S3 client).

**Key layout:** `form-reviews/<organization_id>/<review_id>.jpg`. `athlete_form_reviews.has_image` (migration 0194) says the object exists. A profile merge moves a review to another athlete without touching its key.

**Privacy rules:**
- The bucket must be **private** (no public access, no public URL). Images reach people only through the route above.
- The server re-encodes every upload with sharp: EXIF orientation applied, then written as a fresh JPEG with **no metadata** (EXIF, GPS, camera, time stripped), longest side at most 2400 px. The file type is checked from the decoded bytes, not the extension.
- These are full-body images of minors. The coach **crops to the one athlete** before upload: a group frame shows other children.
- The media release confirmed on the review covers the kinogram too.
- The object is deleted with the row on every delete path, after the transaction commits: the review delete route, `deleteAthlete`, `hardDeleteUser`, `deleteOrganization`, COPPA deletion, and the clashing reviews a profile merge drops. A failed bucket call is logged and never fails the delete.
- **Orphan sweep:** `npm run media:sweep-orphans` lists objects that no review with `has_image` owns (a failed delete, a database cascade, a down migration); `-- --apply` deletes them. Run it when no upload is in flight.
- The COPPA data export (JSON) lists `hasImage` and `imageFile` (`form-review-<id>.jpg`) per review but does not contain the image; support sends the file to the parent on request (fetch it as a site admin through the GET route).

## Web

`FormReviewsCard` (`mode="coach"` on the athlete profile, `mode="athlete"` first on `/my-dashboard`) and `AddFormReviewDialog`. The athlete card shows a "New" dot on rows created after the last visit (kept in `localStorage` key `form-reviews-seen:<athleteId>`, optional: the card works if storage throws) and hides itself on error.

## Testing

```bash
npx vitest run packages/web/src/components/athlete/__tests__/FormReviewsCard.test.tsx \
  packages/web/src/components/athlete/__tests__/AddFormReviewDialog.test.tsx \
  packages/web/src/lib/__tests__/athlete-form-reviews-api.test.tsx
npx vitest run packages/api/services/__tests__/media-storage.test.ts
npx vitest run --config vitest.integration.config.ts tests/integration/athlete-form-reviews.test.ts tests/integration/form-review-images.test.ts   # needs a Postgres
npx playwright test tests/e2e/form-reviews-crud.spec.ts          # local until #490
```
