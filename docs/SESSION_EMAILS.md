# Session emails: the day-before reminder (AM-FEAT-038, E9)

Each athlete with an active booking on a published session tomorrow gets one "Reminder" email: session, time, address and map link, the waiver link when no waiver is on file, and a cancel link. It covers training, program dates and evaluations. There is no setting for it.

## When

- `jobs/session-email-job.ts` runs every minute. It calls `queueReminderEmails()` and then sends what is due.
- Reminders are queued from **9:00 to 21:00 the day before, in the time zone of the session**. When no server ran at 9:00, they go out later that day.
- The 21:00 limit covers queueing only. A retry of a refused email can be sent after 21:00. A minor's own copy that is still unsent at 21:00 is held until 7:00, which is the day of the session, and is then dropped. The parent's copy still goes.
- Not queued for a booking made, or a session published, edited or moved, at 9:00 or later that day.
- An error while queueing one session is logged by name and does not stop the reminders of later sessions or the other emails. Reminders are sent after all other emails that are due.

## Who

The rules of the other session emails apply: only verified addresses, an adult or a minor plus the parent, the parent only when the athlete is or may be under 13. A family without a verified address gets none. A paused athlete with a booking is reminded; an athlete with an evaluation is paused until the coach ends it.

Nothing is queued while Sessions is off or the organization is deactivated.

## Once, and only when still true

- One email per booking, session date and recipient (`dedupe_key` `reminder:<booking>:<date>:<recipient>`), also with several servers. A session that moves to another day gets a new reminder for that day.
- It is checked again when it is sent: nothing when the booking ended, the session was cancelled, or it is not tomorrow any more. So a reminder that the provider refused is never sent on the day of the session.

## Add to calendar

`booked`, `reminder`, `changed`, `enrolled`, `times_changed` and `repeat_changed` carry "Add to Google Calendar" links (`packages/shared/session-calendar.ts`); cancellations and removals do not.

- A link is a **one-time copy**: the calendar entry does not follow later changes. The three change emails ask the family to delete the old entry.
- Only for dates that have not started. After each date's cancel link; with several dates, each label names its date.
- Above 30 dates an email has one link to `/my-sessions` instead (it needs a login), because Gmail cuts off long emails, which would hide cancel links.
- The link holds the session's name, focus, time, zone and place as in the email. Never an athlete name.

## Before you release

Check the daily and monthly limit of the Resend plan. Reminders share it with invitations, password resets and every other email, and most of them go out right after 9:00.

## Files and tests

`packages/api/services/session-email-service.ts`, `packages/api/jobs/session-email-job.ts`. Tests: `tests/integration/session-emails.test.ts` ("reminder the day before"), `packages/api/jobs/__tests__/session-email-job.test.ts`.
