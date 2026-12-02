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

## Web

`FormReviewsCard` (`mode="coach"` on the athlete profile, `mode="athlete"` first on `/my-dashboard`) and `AddFormReviewDialog`. The athlete card shows a "New" dot on rows created after the last visit (kept in `localStorage` key `form-reviews-seen:<athleteId>`, optional: the card works if storage throws) and hides itself on error.

## Testing

```bash
npx vitest run packages/web/src/components/athlete/__tests__/FormReviewsCard.test.tsx \
  packages/web/src/components/athlete/__tests__/AddFormReviewDialog.test.tsx \
  packages/web/src/lib/__tests__/athlete-form-reviews-api.test.tsx
npx vitest run tests/integration/athlete-form-reviews.test.ts   # needs a Postgres
npx playwright test tests/e2e/form-reviews-crud.spec.ts          # local until #490
```
