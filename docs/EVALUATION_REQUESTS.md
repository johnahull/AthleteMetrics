# Evaluation requests (AM-FEAT-038)

A family without an account asks for an evaluation on the public schedule. The coach approves, the family pays outside AthleteMetrics, and the coach marks it paid. Only then is there an account and a booking.

## Flow

| Status | What happened | Takes the place |
|---|---|---|
| `unconfirmed` | The family sent the form. Nobody but the family knows. Deleted after 48 hours. | No |
| `requested` | The family confirmed with the emailed link. Every coach and org admin with a verified address gets an email, without a name or an answer. | No |
| `awaiting_payment` | The coach approved. The family gets the "after approval" message, the payment link and the waiver link. | Until `hold_until` |
| `awaiting_consent` | Marked paid or waived, and the athlete is under 13: the parent gets the consent email. | Until `hold_until` |
| `booked` | The athlete is booked. | As a booking |
| `declined`, `expired` | The coach declined, the session was cancelled, or the session started before the booking. Deleted after 30 days, or with the account (see "Under 13"). | No |

- `hold_until` is the organization's hours to pay after the approval (see "Settings"), but not later than the start of the session. The time for consent is another 72 hours (`EVALUATION_CONSENT_HOURS`), whatever the setting.
- **After `hold_until` the place is free for others, but the request stays open** until the session starts: a family may have paid in time. The coach can still mark it paid, book it or decline it. Marking paid and booking then need a free place (409 `full`), checked under the session lock. The confirm link of the family answers 404 from then on, because it may no longer promise the time.
- **The clock decides, not the job.** `holdsPlace()` and `isFull()` in `services/session-changes.ts` compare `hold_until` with now; the hourly job only stores the result. `isFull()` is the one count of taken places, for bookings, the family schedule and the public page. Read it under `lockSession` before a write that takes a place.
- Approving declines the other requests for the session once it is full. With one spot, that is always.

## Settings

An org admin sets these with the other session settings (`PUT /api/organizations/:id/session-settings`):

- **Hours to pay** (`evaluationHoldHours`, 24 to 168, default 72). It counts from the next approval on; requests that are approved already keep their time.
- **Ask about injuries** (`evaluationAsksInjury`, on by default). Off: the form does not have the question, and the API needs no answer and stores none, also if one is sent. The coach must ask the family. Answers from before stay until the usual cleanup. On again: a form that was opened before is refused with `needs_injury_answer`.

## Mark paid or waived

AthleteMetrics does not see the payment; the coach checks the payment page. The coach then says who the athlete is. Nothing is preselected.

- **New athlete:** a paused, inactive account, the membership, the parent email and link (none for an adult) and the booking are saved in one transaction. The invitation goes out after that. The coach ends the pause on the profile after the evaluation.
- **A member:** that person is only booked. What the family typed never changes the profile, the parent on file or the pause, and nobody is invited. The page suggests members of the same organization with a similar name, birth date or email; the coach decides.
- **Under 13:** nobody is booked before consent. When it is confirmed, the coach books with one click. An existing athlete under 13 without consent is refused. The coach can send the consent email again until the parent answers, 10 minutes after the last one at the earliest, and only to the parent email that is on the profile.
- **No consent, no account:** when the request is declined or expires, the hourly job deletes the account that "mark paid" made, and the request with it (`services/evaluation-account-cleanup.ts`, `storage.deleteAthlete`, a COPPA audit entry). A request expires at the start of the session; after the hold also when the parent refused or the consent link no longer works. Only accounts of this flow (their username starts with `athlete_pending_eval_`), and never one that ever had consent, is booked, or has other data.

### Refunds

When the job deletes such an account and the coach had marked it **paid**, it keeps one note in `evaluation_refund_checks`: the parent's email and the date it was marked. A waived payment leaves no note, because there is nothing to refund. Nothing about the child. The requests page shows it to the coaches and admins of the organization, so they can refund, until one of them dismisses it; that deletes the note. The job deletes a note 180 days after the payment was marked (`EVALUATION_REFUND_DAYS`). **Provisional: this period still needs the owner's decision.**

A parent's data request covers these notes: the export has them and the deletion deletes them, in every organization, when the athlete, a linked parent or a consent has proven that address. Deleting the organization deletes them too. Deleting an athlete without a data request does not.

## Rules

- Only a coach or org admin of the request's organization, or a site admin; everyone else gets 404 (`coachOf`, `hasOrgRole`; never the session role).
- The injury answer, when the organization asks for it, is for coaches and admins who are members of the organization, not for a site admin without a role. Never put it in an email, a public answer, a log, AI or MCP. "Yes" and "Not sure" show "Call first".
- An athlete cannot be checked in to an evaluation without a waiver on file, also when the organization does not require waivers for training.
- While a request waits, the session's date, time, location, booking mode and age group cannot change, and it cannot be deleted. Cancelling declines the requests and emails the families. After `hold_until` a request no longer blocks these changes.
- A new address or map link of the location is told to the families whose request holds a place. That email has no address: they get it with the booking.
- The confirmed request proves the address for this athlete only (`services/verified-address.ts`), so the booking emails can be sent before the parent has an account. For an adult it counts for their own account.

## Data kept

Thirty days after the session, the job clears the email, phone, parent name and injury answer of a **booked** request. The athlete's profile keeps what it needs. **Provisional: this period still needs the owner's decision.** From then on the request no longer proves the address: booking emails go out only if the parent accepted the invitation, or gave consent from that address.

Child data requests (export, deletion, profile merge) cover the requests: `services/athlete-session-data.ts`.

## API

| Method and path | |
|---|---|
| `GET /api/organizations/:id/evaluation-requests` | `{ requests, refunds, holdHours }` |
| `DELETE /api/evaluation-refunds/:id` | Dismisses a refund note |
| `POST /api/evaluation-requests/:id/approve` | 409 `full` or `answered` |
| `POST /api/evaluation-requests/:id/decline` | |
| `POST /api/evaluation-requests/:id/complete` | `{ payment: "paid" \| "waived", athleteId: uuid \| null, accept?: [] }`; 409 `needs_confirmation` with `warnings` |
| `POST /api/evaluation-requests/:id/send-consent` | Sends the consent email again; 409 `consent_answered`, `too_soon`, `other_parent_email` or `full`; 429 with the limit of the other consent emails |
| `POST /api/evaluation-requests/:id/book` | After consent; 409 `needs_consent` before it, `full` after the hold |

`complete`, `send-consent` and `book` answer `{ status, emailed }`; `emailed: false` means the email did not go out.

## Files and tests

- `services/evaluation-request-service.ts` (family, decline, job), `services/evaluation-account-cleanup.ts`, `services/evaluation-approval-service.ts` (coach), `routes/evaluation-request-routes.ts`, `routes/evaluation-approval-routes.ts`
- `packages/web/src/pages/session-requests.tsx`, `components/sessions/CompleteRequestDialog.tsx`
- Migrations 0204, 0205 and 0207 (numbers provisional; 0206 is the invitations)
- `tests/integration/evaluation-requests.test.ts`, `evaluation-approval.test.ts`; `tests/e2e/evaluation-requests.spec.ts` (run locally until #490)
