# Session emails (AM-FEAT-038)

## The sender

Every session email, evaluation request emails included, is sent as `"<organization> via AthleteMetrics" <EMAIL_FROM_ADDRESS>`. The address is the same for every organization, so an organization sets nothing up. The name is cleaned for the mail header (`EmailService.fromHeader`); when nothing is left of it, `EMAIL_FROM_NAME` is used.

## Who is a minor

The same for every session email (`isMinor` in `session-email-service.ts`): the birth date decides. Without one, an athlete is a minor when `users.is_minor` is set or a birth year is on file that does not prove 18, also when a coach set the group "adult". Only when neither says so does the coach's group decide, and without a group the athlete counts as a minor. So the parent gets a copy, the athlete's own copy waits for the night, and only the parent is written to when the athlete is or may be under 13.

This is a rule for emails only. Booking, waivers and check-in follow the birth date or the coach's group (`isAdultOn`).

## Message to the roster (E10)

From the roster page a coach emails a short text to the families of everyone booked on **one** session: "Message roster", `POST /api/sessions/:id/messages` with `{ messageId, message }`. The answer is `201 { athletes, unreachable: [name] }`.

- **Who may:** a coach or org admin of the session's organization or a site admin, with Sessions on; everyone else gets 404. The sender needs a verified address, because families reply to it (409 `sender_unverified`).
- **When:** the session is published and has not ended. 5 messages per session in 24 hours (409 `message_limit`), and 20 requests per coach in 15 minutes.
- **Who gets it:** athletes with an active booking who are members. Not the families of evaluation requests that are approved but not booked. One email per athlete and recipient, so a parent of two booked athletes gets two.
- **Parent first:** a minor's own copy goes out only after the provider accepted the parent's copy. When the parent has no verified address, or that copy is given up, the minor gets nothing. This is stricter than E7, which the other emails follow.
- **Proof of the parent address:** only a parent's. The consent for this athlete, an evaluation request that a parent made for this athlete, or an account with that address that can be the parent's. Not the athlete's own account, not the account of a sibling or teammate who is or may be a minor, and never an account that is itself the child of a parent link, active or ended:
  - With a birth date, the account must be an adult's. Without one, `users.is_minor` rules it out, and a birth year must prove 18.
  - With neither date nor year, it counts when an active link makes it a parent of this athlete, or when nothing shows an athlete (no athlete role, no parent email on file). Parent accounts have no birth date.
  - So a family that shares one mailbox cannot be reached until the parent confirms the address.
- The email shows the coach's text last, under "From the coach:", apart from the lines of the app.
- At night a minor's copy waits until 7:00, unless the session starts within 12 hours of the message.
- **Replies** go to the sender's verified address. A minor's copy has no reply address and asks to answer through a parent.
- Nobody reachable: 409 `nobody_reachable` with the names. Nothing is written, and it does not count for the limit.
- It is dropped when it is sent if the booking ended, the session was cancelled or is over, Sessions was switched off, or the sender is not a coach there any more.
- `messageId` comes from the client, which makes one per text and reuses it when the coach tries the same text again. The same one again returns the first answer and sends nothing.
- **Logistics only: no names and nothing about health, because everyone gets the same text.** The dialog says so; nothing checks it.
- The text is only in the outbox rows (`payload.note`), so it goes with the athlete's data and is in the data export. `session_history` has `message_sent` with the id and the number of athletes, without text or names.

## The day-before reminder (E9)

Each athlete with an active booking on a published session tomorrow gets one "Reminder" email: session, time, address and map link, the waiver link when no waiver is on file, and a link to answer (program date) or cancel (any other session). It covers training, program dates and evaluations. There is no setting for it.

### When

- `jobs/session-email-job.ts` runs every minute. It calls `queueReminderEmails()` and then sends what is due.
- Reminders are queued from **9:00 to 21:00 the day before, in the time zone of the session**. When no server ran at 9:00, they go out later that day.
- The 21:00 limit covers queueing only. A retry of a refused email can be sent after 21:00. A minor's own copy that is still unsent at 21:00 is held until 7:00, which is the day of the session, and is then dropped. The parent's copy still goes.
- Not queued for a booking made, or a session published, edited or moved, at 9:00 or later that day.
- Not after a No. A reminder that waits when the No comes is dropped.
- An unanswered program date on Monday can wait for the weekly email, see below.
- An error while queueing one session is logged by name and does not stop the reminders of later sessions or the other emails. Reminders are sent after all other emails that are due, except the weekly ones.

### Who

The rules of the other session emails apply: only verified addresses, an adult or a minor plus the parent, the parent only when the athlete is or may be under 13. A family without a verified address gets none. A paused athlete with a booking is reminded; an athlete with an evaluation is paused until the coach ends it.

Nothing is queued while Sessions is off or the organization is deactivated.

### Once, and only when still true

- One email per booking, session date and recipient (`dedupe_key` `reminder:<booking>:<date>:<recipient>`), also with several servers. A session that moves to another day gets a new reminder for that day.
- It is checked again when it is sent: nothing when the booking ended, the session was cancelled, or it is not tomorrow any more. So a reminder that the provider refused is never sent on the day of the session.

## Is the athlete coming? (answers and the weekly email)

A family answers Yes or No for each program date. For any other session it answers Yes or cancels the spot. The rules are in CLAUDE.md.

### Links

| Email | Program date | Any other session |
|-------|--------------|-------------------|
| `booked` | "Answer", or "Change your answer" after a Yes | "Cancel here" |
| `reminder` | the same | "Cancel here"; without an answer "Answer" (its page also cancels) |
| `enrolled`, `times_changed`, `repeat_changed`, `booked` with several dates | the same, one per date | "Cancel <date>" |
| `changed` | "Answer" | "Answer" (its page also cancels) |
| `weekly` | one link "Answer for this week" | the same link |

Answer links open `/session-reply`, cancel links `/cancel-booking`. An old cancel link of a program date shows Yes and No. Opening a page changes nothing.

A link works only while the address is still that of the same recipient, parent or athlete, and still verified. The page shows the first name, the sessions and the times, never an address. The link of a weekly email opens the dates that were in that email when it was sent (`payload.sentBookingIds`; the dates of every try count, because a refused one may have arrived). A date the athlete was taken off is not shown: its session may have changed since. A session that was cancelled, or a spot the family cancelled, is shown as such. When no date is left, the link does not work.

Limits: 30 requests per 15 minutes per link and IP address, and 300 per IP address, because families can share a network.

### The weekly email

- Off by default. `SESSION_WEEKLY_EMAIL_ENABLED=true` turns it on for every organization with Sessions on; the job reads it on every run. With the switch off, emails that are queued or wait for another try are dropped, and the reminder of Monday goes out.
- `queueWeeklyEmails()` runs before the reminders are queued, on **Sunday from 16:00 to 21:00 in the time zone of the session**.
- One email per athlete, organization, week and recipient (`dedupe_key` `weekly:<organization>:<athlete>:<Monday>:<recipient>`), with every date from Monday to Sunday that has no answer. Nothing unanswered, no email. A date added after it was queued is not in it.
- It has the name, time, address and map link of each date, the waiver link once when no waiver is on file, and one answer link.
- Checked again when it is sent: a date that was answered, ended, cancelled or moved out of that week is left out, and an email without dates is dropped.
- Sent after every other email that is due, reminders included.

### The reminder of a Monday program date

The reminder is due on Sunday at 9:00 and the weekly email asks the same at 16:00, with the same facts.

A recipient who **got** the date in a weekly email gets no reminder for it, also after an answer. Only the address counts that the reminder would go to now: when it was corrected since, the new address gets the reminder, once it is verified.

While the weekly email is on, the reminder of an **unanswered** program date on Monday also

- is not queued before 16:00;
- waits until 19:00 for a weekly email that is still waiting or being sent, and then goes out;
- goes out when that recipient has no weekly email with that date, or it was dropped or given up.

A date that was answered before the weekly email was sent, any other session and any other day follow the normal rule.

### No on the day of the session

A No for a session today sends `said_no` to every coach and org admin, once per coach, booking and start time. It is dropped when the answer changed or the session moved before it was sent. A later No puts the dropped email back in the queue, also while the job is dropping it. The email points to the roster for the current answer.

## Add to calendar

`booked`, `reminder`, `changed`, `enrolled`, `times_changed` and `repeat_changed` carry "Add to Google Calendar" links (`packages/shared/session-calendar.ts`); cancellations and removals do not.

- A link is a **one-time copy**: the calendar entry does not follow later changes. The three change emails ask the family to delete the old entry.
- Only for dates that have not started. After each date's answer or cancel link; with several dates, each label names its date.
- Above 30 dates an email has one link to `/my-sessions` instead (it needs a login), because Gmail cuts off long emails, which would hide the answer and cancel links.
- The link holds the session's name, focus, time, zone and place as in the email. Never an athlete name.

## Before you release

Check the daily and monthly limit of the Resend plan. Reminders and messages to a roster share it with invitations, password resets and every other email, and most of them go out right after 9:00. The weekly emails are all queued at 16:00 on Sunday, at 2 per second for every organization together.

During a deploy, a server with older code cannot send `weekly` and `said_no`. It puts them back, and they go out after the deploy.

## Files and tests

`packages/api/services/session-email-service.ts`, `packages/api/jobs/session-email-job.ts`. Tests: `tests/integration/session-emails.test.ts` ("reminder the day before", "the weekly question", "No on the day of the session", "a message from the coach"), `packages/api/jobs/__tests__/session-email-job.test.ts`.
