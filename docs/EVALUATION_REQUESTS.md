# Evaluation requests (AM-FEAT-038)

A family without an account asks for an evaluation on the public schedule. The coach approves, the family pays outside AthleteMetrics, and the coach marks it paid. Only then is there an account and a booking.

## Flow

| Status | What happened | Takes the place |
|---|---|---|
| `unconfirmed` | The family sent the form. Nobody but the family knows. Deleted after 48 hours. | No |
| `invited` | A coach invited the family, who has not accepted yet. See "Invite a family". | No |
| `requested` | The family confirmed with the emailed link. Every coach and org admin with a verified address gets an email, without a name or an answer. | No |
| `awaiting_payment` | The coach approved. The family gets the "after approval" message, the payment link and the waiver link. | Until `hold_until` |
| `awaiting_consent` | Marked paid or waived, and the athlete is under 13: the parent gets the consent email. | Until `hold_until` |
| `booked` | The athlete is booked. | As a booking |
| `declined`, `expired` | The coach declined, the session was cancelled, or the session started before the booking. Deleted after 30 days, or with the account (see "Under 13"). | No |

- `hold_until` is the organization's hours to pay after the approval (see "Settings"), but not later than the start of the session. The time for consent is another 72 hours (`EVALUATION_CONSENT_HOURS`), whatever the setting.
- **After `hold_until` the place is free for others, but the request stays open** until the session starts: a family may have paid in time. The coach can still mark it paid, book it or decline it. Marking paid and booking then need a free place (409 `full`), checked under the session lock. The confirm link of the family answers 404 from then on, because it may no longer promise the time.
- **The clock decides, not the job.** `holdsPlace()` and `isFull()` in `services/session-changes.ts` compare `hold_until` with now; the hourly job only stores the result. `isFull()` is the one count of taken places, for bookings, the family schedule and the public page. Read it under `lockSession` before a write that takes a place.
- Approving declines the other requests for the session once it is full. With one spot, that is always.

## Invite a family

On the page of a published evaluation session, "Invite a family" asks who gets the invitation: a parent (athlete under 18 on that date; the parent's name is needed) or the athlete (18 or over). It is preselected when the session is for middle school only or adults only. It also takes the contact email and the athlete's name and birth date. The coach also chooses: send the payment link after they accept, or waive the payment.

- When the athlete fits none of the session's levels by age, the server answers 409 `wrong_level`; the coach can send it again with `wrongLevel: true`. A family's own request for such a session is refused.
- The family gets one email, without the athlete's name. Until they press "Accept the invitation" there is no account, no booking and **no held place**: another family can still get it, and the link then says so. Opening the link changes nothing.
- It works for 72 hours (`EVALUATION_INVITE_HOURS`), at most until the session starts; `invitationEnds()` goes by the clock. The job deletes one that nobody accepted 7 days after its link ended, because the coach typed a child's name and birth date.
- **Accepting does what an approval does** (`takePlace`): the organization's hours to pay, the "after approval" message with the payment and waiver links, and the other requests are declined once the session is full. The coach then marks it paid.
- **With a waived payment it also does what "waived" does** (`complete`): it books a new, paused athlete at once, or waits for parental consent under 13. So the coach decides about a possible duplicate when inviting: the server answers 409 `maybe_member` with the names of the members, and the coach can send it again with `newAthlete: true`. A member is added to the session with "Add athlete" instead.
- **The members are checked again when the family accepts.** One the coach has not seen (`known_matches`), for example from another invitation of the same child, stops the booking: the invitation waits as `awaiting_payment` with the payment waived, and the coach chooses who the athlete is.
- **An injury stops the booking too.** When the family's last confirmed request for the same athlete (same mailbox, first name and birth date, any session of the organization) says "Yes" or "Not sure", an invitation with a waived payment waits in the same way, with the badge "Call first". The answer moves to the invitation, and the phone and sport too when the family sent no request for this session. A "No" from another session is not taken over. The emails do not mention it.
- The right of the coach who invited is checked again too. When they are no longer a coach or admin there, or their account is gone, the link answers 409 `unavailable`.
- The family's own confirmed request for the same athlete and session goes when they accept. Its phone, sport and injury answer move to the invitation; a newer "Yes" or "Not sure" from another session replaces only the injury answer.
- After `hold_until` the link still works, but says that the time is no longer held and shows no payment link.
- If the consent email or the invitation to the account does not go out, the page of the family (`emailed: false`) and the email to the coaches say so.
- The coaches get an email when a family accepts, without a name.
- The coach withdraws an open invitation on the requests page. That, and cancelling the session, ends it without an email. The row stays, hidden, until its link would have ended, because it still counts for the limit per mailbox.
- The answer to the coach never says whether the address has an account. If the email does not go out, nothing is kept (`not_sent`).
- Limits: 20 invitations per coach in 15 minutes, 3 per mailbox in 72 hours (open or withdrawn, not accepted), 50 open ones per organization, and one per athlete and session. An athlete who holds a place in the session (booked, or waiting to pay or for consent within the time) cannot be invited to it again (409 `has_place`).
- The phone, sport and injury answer are empty, because the coach does not enter them, unless the family had sent a request. **Ask about injuries before the evaluation**; the page says so. The column `invitation` marks one in the database.

## Settings

An org admin sets these with the other session settings (`PUT /api/organizations/:id/session-settings`):

- **Hours to pay** (`evaluationHoldHours`, 24 to 168, default 72). It counts from the next approval on; requests that are approved already keep their time.
- **Ask about injuries** (`evaluationAsksInjury`, on by default). Off: the form does not have the question, and the API needs no answer and stores none, also if one is sent. The coach must ask the family. Answers from before stay until the usual cleanup. On again: a form that was opened before is refused with `needs_injury_answer`.

## Mark paid or waived

AthleteMetrics does not see the payment; the coach checks the payment page. The coach then says who the athlete is. Nothing is preselected.

- **New athlete:** a paused, inactive account, the membership, the parent email and link (none for an adult) and the booking are saved in one transaction. The invitation goes out after that. The coach ends the pause on the profile after the evaluation.
- **A member:** that person is only booked. What the family typed never changes the profile, the parent on file or the pause, and nobody is invited. The page suggests members of the same organization with a similar name, birth date or email; the coach decides.
- **Under 13:** nobody is booked before consent. When it is confirmed, the coach books with one click. An existing athlete under 13 without consent is refused. The coach can send the consent email again until the parent answers, 10 minutes after the last one at the earliest, and only to the parent email that is on the profile.
- **Another level:** after `hold_until` the coach can change the session's levels or date. If the new athlete then fits none of the levels, "mark paid" and "book after consent" answer 409 `needs_confirmation` with `warnings: ["wrong_level", ...]`, and the coach confirms with `accept`. Under 13 the question comes before the account is made and the consent email is sent. While the place is held the session keeps its levels and date, so a mismatch the coach already confirmed is not asked again.
- **No consent, no account:** when the request is declined or expires, the hourly job deletes the account that "mark paid" made, and the request with it (`services/evaluation-account-cleanup.ts`, `storage.deleteAthlete`, a COPPA audit entry). A request expires at the start of the session; after the hold also when the parent refused or the consent link no longer works. Only accounts of this flow (their username starts with `athlete_pending_eval_`), and never one that ever had consent, is booked, or has other data.

### Refunds

When the job deletes such an account and the coach had marked it **paid**, it keeps one note in `evaluation_refund_checks`: the parent's email and the date it was marked. A waived payment leaves no note, because there is nothing to refund. Nothing about the child. The requests page shows it to the coaches and admins of the organization, so they can refund, until one of them dismisses it; that deletes the note. The job deletes a note 180 days after the payment was marked (`EVALUATION_REFUND_DAYS`). **Provisional: this period still needs the owner's decision.**

A parent's data request covers these notes: the export has them and the deletion deletes them, in every organization, when the athlete, a linked parent or a consent has proven that address. Deleting the organization deletes them too. Deleting an athlete without a data request does not.

## Rules

- Only a coach or org admin of the request's organization, or a site admin; everyone else gets 404 (`coachOf`, `hasOrgRole`; never the session role).
- The injury answer, when the organization asks for it, is for coaches and admins who are members of the organization, not for a site admin without a role. Never put it in an email, a public answer, a log, AI or MCP. "Yes" and "Not sure" show "Call first".
- An athlete cannot be checked in to an evaluation without a waiver on file, also when the organization does not require waivers for training. A coach ticks "Signed waiver on file" in the roster or on the athlete's card. The page shows the current waiver version: check that the signed copy is that version, and that a parent signed it if the athlete was under 18 then. The tick proves only who confirmed it and when, so keep the signed Jotform PDF where you can find it by athlete.
- While a request waits, the session's date, time, location and booking mode cannot change, no level can be removed (one can be added), and it cannot be deleted. Cancelling declines the requests and emails the families. After `hold_until` a request no longer blocks these changes.
- A new address or map link of the location is told to the families whose request holds a place. That email has no address: they get it with the booking.
- A booked athlete gets the day-before reminder, also while the account is paused (`docs/SESSION_EMAILS.md`).
- The confirmed request proves the address for this athlete only (`services/verified-address.ts`), so the booking emails can be sent before the parent has an account. For an adult it counts for their own account.

## Data kept

Thirty days after the session, the job clears the email, phone, parent name and injury answer of a **booked** request. The athlete's profile keeps what it needs. **Provisional: this period still needs the owner's decision.** From then on the request no longer proves the address: booking emails go out only if the parent accepted the invitation, or gave consent from that address.

Child data requests (export, deletion, profile merge) cover the requests: `services/athlete-session-data.ts`.

## API

| Method and path | |
|---|---|
| `GET /api/organizations/:id/evaluation-requests` | `{ requests, refunds, holdHours }` |
| `DELETE /api/evaluation-refunds/:id` | Dismisses a refund note |
| `POST /api/sessions/:id/evaluation-invitations` | Invite a family; 409 `full`, `unavailable`, `already_invited`, `has_place`, `too_many_invitations`, `maybe_member` or `not_sent` |
| `POST /api/public/evaluation-invitations/lookup`, `/accept` | `{ token }`, no sign-in; 404 when it is over, 409 `unavailable` when the place is taken |
| `POST /api/evaluation-requests/:id/approve` | 409 `full` or `answered` |
| `POST /api/evaluation-requests/:id/decline` | Withdraws an open invitation |
| `POST /api/evaluation-requests/:id/complete` | `{ payment: "paid" \| "waived", athleteId: uuid \| null, accept?: [] }`; 409 `needs_confirmation` with `warnings` |
| `POST /api/evaluation-requests/:id/send-consent` | Sends the consent email again; 409 `consent_answered`, `too_soon`, `other_parent_email` or `full`; 429 with the limit of the other consent emails |
| `POST /api/evaluation-requests/:id/book` | After consent; 409 `needs_consent` before it, `full` after the hold |

`complete`, `send-consent` and `book` answer `{ status, emailed }`; `emailed: false` means the email did not go out.

## Files and tests

- `services/evaluation-request-service.ts` (family, decline, job), `services/evaluation-account-cleanup.ts`, `services/evaluation-approval-service.ts` (coach), `services/evaluation-invitation-service.ts` (invite and accept), `routes/evaluation-request-routes.ts`, `routes/evaluation-approval-routes.ts`
- `packages/web/src/pages/session-requests.tsx`, `accept-evaluation.tsx`, `components/sessions/CompleteRequestDialog.tsx`, `InviteFamilyDialog.tsx`
- Migrations 0204 to 0207 (numbers provisional)
- `tests/integration/evaluation-requests.test.ts`, `evaluation-approval.test.ts`, `evaluation-invitations.test.ts`; `tests/e2e/evaluation-requests.spec.ts` (run locally until #490)
