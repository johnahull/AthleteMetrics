# Changelog

All notable changes to AthleteMetrics will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.53.0] - 2027-01-02

### Added
- Compare runs page: head-to-head split table, fly session board, speed by segment and gap charts, acceleration vs top speed scatter, ghost race and a seconds / mph switch. Coaches and org admins only (#1110, #1117).
- The three 10/5 RSI results entered together are linked and shown per attempt (#1101).
- Athletes get a Wellness sidebar link, and the dashboard check-in strip also shows for anytime requests (#1119).

### Changed
- Athlete dashboard is reordered, with new and earlier form reviews in separate cards (#1120).
- Recorded results show the third decimal when stored; sprint and fly bests and gains compare at three decimals (#1102).
- A profile merge, or linking a join request to an athlete, moves all athlete data and keeps the child status. An org admin must administer every organization involved (#1088, #1093).
- Event entry, device import and an athlete's own team result are refused for inactive organizations (#1106).
- Privacy deletion emails and screens name the records that are kept (#1095).
- Each deploy takes a database volume backup before migrations (#1100).

### Removed
- The unused offline measurement queue (#1105).

### Fixed
- Privacy: deletion and export cover every place and every account that holds the athlete's data, including deletion of an athlete by staff (#1086, #1089, #1094, #1096, #1097).
- Parents can again request their child's data export and deletion, revoke consent, and reopen an ended link (#1099, #1103, #1116).
- A deletion request is accepted for a minor known only by birth date (#1108).
- Google and Apple sign-in apply the same account status checks as password sign-in (#1104).
- The impersonation banner and its stop button show again (#1118).
- Athletes in several organizations keep their chosen organization (#1107).

## [0.52.0] - 2026-12-30

### Changed
- **Entering a result for someone else now needs a selected organization.** A team is optional. Entering your own result needs an athlete role. A batch saves the good rows and keeps the bad ones to fix (#1087).
- Organization dashboards, analytics and benchmarks count only that organization's own results, and reports use verified results only, so some numbers will differ (#1038, #1075, #1077, #1015).
- Athlete stats and benchmark status count only the caller's organizations (#1077).
- Events without an organization are managed by site admins only (#994).

### Added
- Yes / No replies for each session (#1070).
- Publish several metrics from one session as one grid (#1024).
- Recipient list and correct completion on the wellness Requests tab (#1081).
- Paired-input config and coaching note on site metrics and benchmarks (API) (#1063).

### Fixed
- Security and access: editing a result cannot move it to another athlete; members read only their own results; roles are checked in the right organization for reports, profile merges, device imports, search, events and invitations; deactivating an athlete ends their sessions; password reset is one transaction; reports about an athlete are shared only with that athlete; CSV exports cannot run as formulas (#1083, #1002, #1017, #1085, #1029, #1000, #1001, #1003-#1005, #1007, #1012, #995, #998, #999, #997, #993).
- Organization on results: staff-entered results and results of athletes on several teams record their organization; team views count results without a team; device imports give a team (#1034, #1056, #1069).
- Results and reports: lower-is-better ranking, one quartile and age calculation, outlier ranges, benchmark counts in PDFs, chart colors, shared report sections (#1021, #1037, #1026, #1064, #1020, #1053, #1025, #1032).
- Wellness: the wellness switch is honored, request access repaired, team status scored against the answered templates (#1014, #1057).
- Teams: membership history is kept and team filters follow the current roster (#1052, #992).
- CSV column mapping and preview, invitation link copy, metric sport picker, tier group sport (#1082).
- Photo import never writes a result to a guessed athlete (#1022).
- Absolute email links and the master email switch; range benchmarks save; stale screens, password form and at-risk labels (#1018, #1013, #1019).
- Dashboard follows the role in the current organization; the unused age field is gone from result editing (#1059, #1080).
- Database: missing audit actions and baseline indexes; the migration runner no longer skips pending migrations (#1028, #1051, #1027).

### Internal
- Large test repair and cleanup, shared helpers, removal of dead code and scripts, and CI deploy fixes.

### Upgrade notes
- Migrations 0212, 0213 and 0214 run on deploy.
- After the deploy, run `scripts/backfill-measurement-organization.ts` as a dry run and review it before `--apply`.

## [0.51.0] - 2026-12-29

### Added
- Coaches can email a message to one session's roster; a minor's copy is sent only after the parent's (#979).
- Month view on the coach sessions page (#980).
- "Add to Google Calendar" for families, coaches and in session emails (#981).
- Clicking the graph on a metric card opens its test history (#989).

### Changed
- Session emails are sent as `<Org name> via AthleteMetrics` (#979).
- Unused packages removed; dependency updates including Vite 8, Vitest 5 and otplib 13 (#982-#988).

### Security
- `npm audit` fixes (#987, #988).

### Deployment notes
- Migration `0211_add_session_date_index`, applied by the deploy. No new environment variables.

## [0.50.0] - 2026-12-26

### Added
- Sessions, a per-organization setting: saved locations (address, map link or both), single sessions and weekly programs, family booking and "My sessions", roster, check-in, attendance history, a public schedule page and cancellation by emailed link (#972).
- Evaluation requests from families without an account, and coach invitations to an evaluation slot, with approval, payment marked by hand, refund notes and parental consent under 13 (#972).
- A yes/no waiver tick, athlete pause and safety information, session emails to verified addresses and a reminder email the day before (#972).
- Sessions repeat on several weekdays with linked dates that can be changed, cancelled or added together (#973).
- Sessions and programs have any mix of three levels: middle school, high school and adult, by age on the session date (#974).

### Changed
- Accepting a parent invitation creates only the parent link, no organization membership or team (#972).
- Changing the primary email address requires verifying it again. An existing account must prove the invited address to accept a parent invitation (#972).

### Security
- Parent rights come only from an active link and a verified email, and links attach only by proof of the address (#972).
- A minor cannot change or clear the parent email on their account (#972).
- Medical notes are removed from the AI (LLM) export (#972).

### Deployment notes
- Migrations `0198` to `0209`, applied by the deploy. No new environment variables.
- Rolling back the code needs `0208_session_levels_down.sql` first; it loses level data.
- After the deploy: run `scripts/repair-parent-memberships.ts` (dry run first), cancel and resend pending parent invitations, and warn parents whose email is unverified (#926).
- Reminder emails share the email provider's daily limit.

## [0.49.0] - 2026-12-24

### Added
- The parental consent email and consent page name the organization the child asked to join. If the pending requests changed since the page loaded, the parent is asked to reload (#957).
- A join link is kept through Google sign-in and profile completion. Profile completion names the organization and lets an under-13 athlete decline it (#958).

### Security
- Google and Apple sign-in are protected against login CSRF: a callback is accepted only in the browser that started the sign-in (#940).
- A user under 18 can no longer change or clear their own birth date, whatever roles they hold. Staff who manage them, or a site admin, can still correct it; a minor with no birth date on file can set it once, in the birth year on file if there is one (#932).
- The birth date lock for users under 18 can no longer be bypassed by accepting an invitation the user sent to themself, or by a site admin under 18 impersonating another user to edit or import their own record.
- An account with no birth date or birth year on file that is known to be a minor's (minor flag, parental consent status, or a parent email on the account or on the athlete invitation) can no longer enter an adult or unusable birth date as its first one; a coach or organization admin who manages the whole account, or a site admin, enters it instead. Limits: a birth date is self-declared, so a new signup with no such record can still enter any date, and a child known to be a minor can still claim to be 13 to 17.
- An adult whose account is marked as a minor's can change but no longer clear their own birth date, since they could not enter it again.
- Users can no longer clear their own parent email while no birth date is on file, and saving the profile page no longer clears it.
- When starting parental consent fails during profile completion, the account stays marked as a minor's.

### Fixed
- After joining an auto-approve organization, the organization appears in the switcher without a page reload (#967).
- Join links work for signed-out visitors, and the join request is created at registration, including for under-13 athletes. Staff do not see it until the parent consents (#954, #956).
- The service worker no longer caches the Google and Apple sign-in redirects, which could send a user to the provider with an old state (#940).
- Clearing an athlete's birth date also clears the birth year derived from it (#932).
- When staff enter or confirm an athlete's birth date in the athlete form or an athlete CSV import, the minor flag now follows it. Clearing an under-18 date in the form sets the flag. The parental consent status does not change.

### Changed
- Public report links open without sign-in now include opted-in form-review videos for minors and athletes with no birth date; the parent media release on each review covers this. Existing links do not change; create a new link.
- Starting parental consent, or a parent denying or revoking it, now makes the athlete's existing individual-report public links sign-in only.

### Deployment notes
- No migrations and no new environment variables.

## [0.48.0] - 2026-12-23

### Added
- Public report links show the form-review videos the coach ticked "include on reports". Kinogram images stay off public links. A link open without sign-in carries videos only when the athlete's birth date shows 18 or older when the link is created (#950).

### Security
- COPPA deletion now removes the athlete's individual report snapshots, so an existing public link no longer survives a deletion request (#950).

### Changed
- CI: integration tests run faster and in 4 shards, on pull requests and in the deploy workflows (#944, #945, #946).
- CLAUDE.md correction (#942).

### Deployment notes
- No migrations and no new environment variables.
- Existing public links do not change; create a new link to include videos.

## [0.47.0] - 2026-12-23

### Added
- A saved team or individual report can be edited (`/reports/:id/edit`): name, description, timeframe, metrics, benchmarks and charts. For coaches, org admins and site admins of the report's organization; eval reports stay frozen (#931).
- The benchmark list has a "Selected only" toggle (#931).
- Coaches can write a note on any measured metric in an individual report, including metrics with no benchmark (#933).

### Security
- `PUT /api/reports/:id` no longer lets an individual report be pointed at an athlete outside the report's organization (#931).

### Changed
- Dependencies: `react-hook-form` 7.90.0 (#917).

### Fixed
- CI: the E2E suite no longer exhausts the athlete rate limit. New optional `ATHLETE_RATE_LIMIT`, default 100 unchanged (#938).

### Deployment notes
- No migrations and no required environment variables.

## [0.46.0] - 2026-12-21

### Added
- Data Entry has a **Run Entry** tab (`/data-entry?tab=run`) with the run form inline. After a save it clears the times, keeps athlete, date, run type and team, and focuses the final time for the next run. The Add Run button is gone from the Single Entry tab; the athlete profile, event Results tab and athlete self-entry are unchanged (#913).

### Changed
- Dependencies: `react-chartjs-2` 6.0.1, `@hookform/resolvers` 7.0.22, `ws` 8.23.3 (#915, #916, #918).

### Deployment notes
- No migrations and no new environment variables.

## [0.45.1] - 2026-12-20

### Changed
- The API tokens card moved from Notification settings to the Profile page (`/profile`) (#910).

### Deployment notes
- No migrations and no new environment variables.

## [0.45.0] - 2026-12-19

### Added
- MCP server: `POST /mcp` lets a coach's AI agent (Claude Code, Claude Desktop, Agent SDK) read training data and push measurements. Personal API tokens (Notifications, API tokens card; scope read or read_write; hashed at rest), an organization switch for AI agent access, and a coach review queue for AI-pushed measurements (#875, #876, #877, #878). Form review tools and token kinogram upload (#904). Off unless `MCP_ENABLED=true`. Guide: `docs/MCP_SERVER.md`.
- Sprint runs can be added by hand: a dash with gate splits, and a 10 yd / 10 m fly (#905).

### Changed
- Reports: people who are not writers reach a report only through a share, their child's share, or their own report; share listings follow membership (#900).
- Access changes (role removal, deactivation, password change) now end the user's sessions, and OAuth sign-in no longer re-activates a deactivated account (#901).
- Team writes and coach reads use the role in the data's own organization (#899).
- AI insights fail closed for athletes who are under 13 or whose age is unknown (#898).
- Dependencies: `vite` 7.3.8 (critical advisory GHSA-p4f5-76q4-ffq7) (#902).

### Fixed
- Changing an athlete's birth date re-derives the age on their measurements (#906).
- Device import treats an out-of-range run time as no time instead of failing (#903).

### Deployment notes
- One migration: `0196_add_api_tokens` (new `api_tokens` table and audit actions). It has a down migration.
- New optional environment variable `MCP_ENABLED` (default off).

## [0.44.1] - 2026-12-15

### Changed
- Sprint runs and Flying runs cards on the athlete profile: the all-time best star now marks every time column (gate times too) and the Top mph column, including a column with only one value. The Flying card's "Other run-in" column is not starred (#894).

### Deployment notes
- No migrations and no new environment variables.

## [0.44.0] - 2026-12-14

### Added
- Sprint runs and Flying runs cards on the athlete profile star the all-time best time in each segment column (sprint intervals; yard fly 10-20 / 20-30 / 30-40 yd), counting manual and photo entries (#890).

### Changed
- Athlete dashboard: the "Last 4 weeks" recap now sits above "Last session" and shows the one-snapshot note (plus the growth-spurt note for confirmed under-14s) when it reports a lower result (#889).
- Metric cards in each group are ordered newest-tested first, on athlete and coach views (#883).
- Dependencies: `helmet` 8.3 to 9.0 (requires Node 22+), `@neondatabase/serverless` 1.2.2, `@radix-ui/react-switch` 1.4.4, `sharp` 0.35.6 (#884, #886, #887, #888).

### Deployment notes
- No migrations and no new environment variables.

## [0.43.0] - 2026-12-13

### Changed
- Top Speed (MPH) is the fastest 10-yard fly with a 20 or 30 yard run-in of the day (`FLY10_TIME` and `FLY10_TIME_RI30`), for every way of entering results: typed, CSV, photo, event grid and device import. It is made by the derived-metric calculator (`10 / time * 2.045`), so a Flying 20 (both legs) and the 20-30 and 30-40 yd gaps of a dash count, and run-ins of 5, 10 and 15 yd never do. The device import no longer writes its own top speed from dash gates (the 10-20 yd gap, a 10 yd run-in, and the 40-50 / 50-60 yd gaps of a 60 yd dash stopped counting); top speeds it wrote since 0.42.0 stay, and as direct values they still win over a calculated one for their day (a later faster typed leg does not replace them).
- Derived metrics can take a source from alternative metric codes (`calculationConfig.alternativeSources`); migration 0195 sets this up for `TOP_SPEED_MPH` (only where it still has the production formula).

### Fixed
- Device import: derived metrics are recalculated for the imported dates, so a Flying 20 on a new day now gets its first calculated top speed (before, only days that already had a calculated value were recalculated), including organization-own derived metrics. Earlier imports are not changed: recalculate them with the org-admin derived-metric recalculation.

### Deployment notes
- Migration 0195 runs on deploy. No new environment variables.

## [0.42.0] - 2026-12-09

### Added
- `FLY20_TIME` metric (20-Yard Fly, 20 yd run-in): 20 yards timed after a 20-yard run-in, validation 1.6-6.0 s, no benchmarks yet. Migration 0191 adds it and enables it for every organization that has `FLY10_TIME` enabled. A 40 yd dash now also derives `FLY20_TIME` (gate 20 to gate 40, one value per day, the fastest wins).
- `DASH_60YD` and `DASH_50YD` metrics (60- and 50-Yard Dash), no benchmarks yet. Migration 0192 adds them and enables them, and `TOP_SPEED_MPH`, for every organization that has `DASH_40YD` enabled; it also adds `TOP_SPEED_MPH` (mph, higher is better) where it is missing. Device (DashR) import maps a yard Dash of 60 yd to `DASH_60YD` with its gates at 10-50 yd as splits (the 50 yd gate is `DASH_50YD`), and 50 yd to `DASH_50YD`. A 60 derives the same flies as a 40 (`FLY10_TIME`, `FLY10_TIME_RI30`, `FLY20_TIME`).
- Device (DashR) import derives a top speed (`TOP_SPEED_MPH`) from every yard dash: 36000/1760 mph over the fastest 10 yards between two gates of one run (never a 5 yd gap or the start). One value per day, the fastest wins, values outside 10-25 mph are flagged, and nothing is derived when the file has a direct top speed. Gate-derived speed reads about 1-3% below a GPS or radar peak. New yard dash imports (20, 30, 40 and 60 yd) now create a top speed; earlier imports do not get one unless the file is imported again. AI insights treat that top speed and the fly time from the same 10 yards as one result, not two strengths.
- Result chips and notes (AM-FEAT-033): each result row on eval reports and individual reports shows a status chip (Ahead / Near average / Behind) and one status sentence, built from templates with no AI and no numbers. Coaches can edit or hide a note on an individual report (`PATCH /api/reports/:id/result-notes`) and ask for AI drafts (`POST /api/reports/:id/result-notes/generate`, never saved by themselves; needs AI enabled and, for under-13 or unknown-DOB athletes, parental consent). Migration 0190 adds `reports.result_notes` (#837, #838, #839, #840).
- Run media on form reviews (AM-FEAT-035): a review can link a training session and one device run, and can carry a kinogram image instead of or as well as the video. Review links and an add button appear on the run rows, kinograms open from the run row, and a review marked `include_on_reports` appears on the individual report (never on public report links). Kinograms are stored in a private S3-compatible bucket and served only through `GET /api/athlete-form-reviews/:id/image`. Migrations 0193 and 0194 (#861, #862, #863, #864, #865).
- Athlete dashboard insights: ordered cards, honest trends, last session and a 4-week recap, then where you stand, the next level and set-as-goal (#829, #830). Metric cards on the athlete and coach dashboards are grouped by category (#866).
- Sprint runs and Flying runs cards on the athlete profile: a Top mph column, collapse, and standalone fly drills grouped and summarized (#843, #844, #845, #846). Reports get an Off / Summary / Every run level for the run sections, and the report cards apply it with a note when rows are capped (#853, #854).

### Changed
- Device (DashR) import: a yard `Flying` row with Start Distance 20 and Final Distance 20 is now one `FLY20_TIME` run (Final Time) instead of the two separate 10 yd flies of 0.41.1 (#831). With a gate at 10 yd it carries both 10 yd legs as splits of the same run: `FLY10_TIME` (Split Time 1) and `FLY10_TIME_RI30` (Final Time minus Split Time 1). Other Start Distances get a `Flying 20: only a 20 yd run-in is supported` warning; a bad or missing gate keeps the run without splits. A "replace" re-import of a file imported by 0.41.1 deletes its old `FLY10_TIME` / `FLY10_TIME_RI30` rows; "skip" skips the run.
- Dependencies: `zod` 3.25 to 4.6.7, `drizzle-zod` 0.7 to 0.8.3 and `@hookform/resolvers` 4 to 5.9 (#868, #869). API response keys and stored data are unchanged; a missing field still reports `Required`. Also `vite-plugin-pwa` 2.0.0, `chart.js` 4.6.2, `@playwright/test` 1.65.2 and `@anthropic-ai/claude-code` (#856, #857, #858, #860).
- The production deploy workflow now verifies the new build and waits for it (#836). Device import derives its supported Start Distance list from one place and gives clearer duplicate keys (#833).

### Fixed
- Device (DashR) import: a date written with a one-digit month or day (DashR writes `12/3/2026 15:29:00`) now keeps its run time, so re-imports match runs by time instead of by value.
- Device import: a derived value (for example a fly from a 40 yd dash) no longer deletes the day's direct runs on a "replace" import.
- Reports: tracking metrics, which have no better direction, no longer get a better or worse trend (#867).

### Security
- `zod` 4.6.7 fixes GHSA-mrhx-c7xc-m3w5 (memory exhaustion on oversized constrained collections). The Security Audit no longer accepts that advisory (#869).

### Deployment notes
- Migrations 0190 to 0194 (`npm run db:migrate:manual`): report result notes, FLY20_TIME, DASH_50YD / DASH_60YD / TOP_SPEED_MPH enablement, form review run link, form review image.
- Optional environment variables for kinogram uploads: `BUCKET_ENDPOINT`, `BUCKET_NAME`, `BUCKET_ACCESS_KEY_ID`, `BUCKET_SECRET_ACCESS_KEY` (and `BUCKET_REGION`, `MAX_KINOGRAM_FILE_SIZE`). Without all four, image upload answers 503 and everything else works. The bucket must stay private.
- Run `npm install --legacy-peer-deps` for a fresh local install (the lockfile now holds zod 4).

## [0.41.1] - 2026-12-03

### Fixed
- Device (DashR) import: a yard `Flying` row with Final Distance 20 and a gate at 10 yd (for example Start 20, Split 10) is imported as two 10 yd flies instead of being skipped as an unsupported drill. Leg 1 is Split Time 1; leg 2 is Final Time minus Split Time 1, with a run-in 10 yd longer. Start 20 gives `FLY10_TIME` and `FLY10_TIME_RI30`. Rows that cannot be split get a specific `Flying 20: ...` warning. Yards only; metric rows are unchanged, and a Start of 0 or 1 still imports as a dash. Both legs count as direct runs, so one physical run adds two to the imported-run count (#831)

### Security
- `dompurify` 3.5.1 (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j) (#831)

### Deployment notes
- No migrations, dependency changes beyond the lockfile update above, or new environment variables.
- Not verified against other real DashR exports that Split Distance 1 is measured from the fly-zone start.

## [0.41.0] - 2026-12-02

Includes everything prepared as 0.40.0, which was never published as a release.

### Added
- Sprint form reviews (AM-FEAT-028): a coach stores YouTube sprint-form-review links per athlete, with a title, review date, sprint phase, focus cue, drill, summary, an optional event and a required media-release checkbox. The athlete sees them on `/my-dashboard` and gets a push and an email when one is added (new `form_review` notification type with `push_form_reviews` and `email_form_reviews` toggles). The message carries no title, summary or name, at most one is sent per athlete per 10 minutes, and under-13 or no-DOB athletes get none. Only coaches, org admins and site admins of the review's own organization, and the athlete, can read a review; everyone else gets 404. YouTube links only (watch, shorts, youtu.be), and the stored URL is rebuilt from the video id. COPPA deletion, export and profile merge cover the new table (#817)
- Athlete metric cards (progress, peer comparison and the My Measurements header) state "Lower is better" or "Higher is better", taken from the metric's configured type. Tracking metrics show nothing (#804)

### Changed
- Tracking metrics (for example body weight, height, momentum and peak power) are never ranked: no rank, percentile, top performer or composite weight. Values, team averages, min/max and per-athlete history stay (#806, #809)
- Leaderboard and Most Improved no longer offer tracking, Movement Quality or custom metrics, and the API returns 400 for a tracking metric. The publish page and the report wizard's composite weights no longer offer tracking or Movement Quality metrics (#809)
- Reports list a tracking metric by name only. This also applies to old snapshots and public links, because ranking data is removed when a report is served (#809)
- An athlete with no percentile on any weighted metric has no composite score and no rank, instead of 0. Scores stored in old snapshots are unchanged (#809)
- Dependencies: `resend` 6, `tesseract.js` 7, `@radix-ui/react-tabs` 1.2, `eslint` 10.15 and `terser` 5.51.4 (#811, #812, #813, #815, #816)

### Fixed
- Peer comparison ranks only metrics that have a lower-is-better or higher-is-better direction; tracking and custom metrics get no percentile, and their distribution request returns 400. A custom metric with 10 or more peers no longer fails the whole request (#806)
- The percentile radar no longer plots a missing percentile as the 50th (#809)
- Device (Dashr CSV) imports are dated by the run date, not the upload date. One-digit months and days are read, and a new file no longer inherits the previous file's session date (#808)

### Security
- Lockfile updates for `cross-spawn` 7.1.2 (critical), `ws` 8.23.1 (high) and `qs` 6.17.1 (moderate) clear the Security Audit check (#818)

### Deployment notes
- Migration 0189 adds the `athlete_form_reviews` table and the `push_form_reviews` and `email_form_reviews` columns on `notification_preferences` (idempotent; applied automatically).
- No new environment variables.
- Major dependency bumps (`resend` 6, `tesseract.js` 7) ship in this release: after the deploy, check that an email send and an OCR photo upload still work.
- Device imports: rows with an unreadable date are now skipped with a warning. A one-date import parsed before the deploy and committed after it asks for the file to be uploaded again.
- Rows already imported with the wrong date are not backfilled. After the deploy, for each wrong import, first roll it back in Import History, then upload the original file again. Re-uploading without rolling back leaves the wrong rows. A rollback drops hand edits made to those rows and does not restore rows that an earlier "replace" deleted. History lists only the 50 latest imports.

## [0.39.0] - 2026-11-26

### Added
- Anytime wellness surveys (AM-FEAT-027): a coach assigns a template to athletes once, and each athlete fills it in whenever they like. One live entry per athlete and day; a second submit keeps the earlier entry, which the coach can still see through an "Edited" marker. Anytime requests accept signed-in submissions only. Request lists show 7- and 28-day compliance, and status cards show the last entry date (#794)
- Safety note on the Anytime check-in page: "Check-ins are not monitored in real time. They are best done on waking." (#800)

### Changed
- Device import keeps every run of a drill, not only the fastest. Readers pick the best value, so the best splits of a day are no longer lost. The import review lists each run and marks the best one (#791)
- Device import detects duplicates by run time: separate sessions on one day are all kept, and skip or replace acts only on the same run (#792)
- Dependencies: `web-push` 4, `nanoid` 6, `@anthropic-ai/sdk` 1.11, `express-rate-limit` 8.7.5 (#785, #787, #788, #789)

### Fixed
- Latest and best values are chosen correctly when an athlete has several runs on one day, and Sprint F-V uses the splits of one run (#790)
- Organization and team analytics pick the best value before the row limit, so large organizations get correct results (#793)
- Wellness: sign-in returns to the check-in, notification links open My Requests, profile merge keeps wellness targets, and organization template names and answer values display correctly (#796)

### Security
- Wellness templates, requests, schedules, targets and summaries are limited to the organization they are requested for (#795)

### Deployment notes
- Migration 0187 adds `wellness_requests.is_standing`, `wellness_responses.superseded_at` and a partial index (applied automatically).
- No backfill: earlier imports keep one run per drill.
- No new environment variables.

## [0.38.1] - 2026-11-26

### Security
- Hardened sign-in for accounts that have not completed registration; `/api/enhanced-auth/login` applies the same account checks as `/api/auth/login`.
- Accepting an invitation for an existing account requires signing in as that account; invite links are not returned for such accounts, and invited athletes must belong to the inviting organization.
- Editing, deactivating, deleting or inviting an athlete is limited to coaches and org admins who manage that athlete in their organization.
- Athlete, measurement and team exports and the athlete import work in one organization where the caller is a coach or org admin; athlete members no longer see teammates' contact, age or body details in the athlete list.
- Automatically linked athlete identities share data only after the account verifies the address while signed in.

### Behaviour changes
- Invitees who already have an account sign in before accepting.
- Athletes who have not completed registration see "Invalid credentials" at sign-in; password reset and their invitation still work.
- Linked records from other organizations are hidden until the athlete uses "Verify your email to restore linked records".

### Deployment notes
- Migration 0188 adds the nullable column `email_verification_tokens.identity_proof_at` (applied automatically at startup).
- After deploying, run `scripts/repair-pending-account-passwords.ts` (dry run first, then `--apply`).
- No new environment variables.

## [0.38.0] - 2026-11-21

### Added
- Athlete coaching notes (AM-FEAT-025): coaches and admins keep a dated, organization-scoped log of observations about an athlete (add, edit, delete) on the athlete profile, with an optional category, an optional event link and a pin for active restrictions. Collapsible card (collapsed above 3 notes), quick-add from the dashboard and the command palette. Visible only to coaches, org admins and site admins of the note's own organization; athletes and parents never see them (#771, #772, #780)
- Per-report coach notes for individual reports (goals, season phase, training age, maturation, restrictions, test-day flags, limiter call, sessions per week, retest date, what the coach saw), saved with `PATCH /api/reports/:id/coach-notes`. Writers only: stripped from every read path for non-writers and never in snapshots or share payloads. COPPA deletion, export and profile merge cover them (#753)
- AI insights use the coach notes and goals in the prompt and run as a single call with a hidden analysis step; a "Path to Goal" section appears when goals exist; truncated model output is an error for all providers (#754)
- Organization AI style example (max 1500 chars, org admins only) used for depth, structure and voice (#755)
- Site-admin editable AI insights prompt wording (role, philosophy, per-audience tone, analysis checklist) with an "AI insights prompt" card on the admin page; safety and format rules stay locked in code (#757, #758)
- Org-admin prompt wording (philosophy and tones) layered on the site wording (#770)
- "Meaning for families" field on site metrics and custom org metrics, edited in `/metrics` and the custom-metric form (max 400 chars, scanned for diagnosis, injury, clearance, weight and prediction wording) (#775)
- Family-facing insights: plain-language parent audience as the default for individual reports (#774); meaning-first parent shape with vetted built-in metric meanings and an eval set (#777); same-run split facts and metric relationships (#778); per-report switch to share "What I saw" with families, off by default and locked off for under-13 or unknown-DOB athletes (#776)
- Coaching insights appear first in every non-eval report (web and PDF) and on the public report page; readers never see a model name or AI wording (#773)
- HS football position benchmark tiers (DB, DL, LB, DE, TE, OL, QB, RB, WR) for 40 yd, pro agility, vertical jump and broad jump, from McKay et al. 2020. Not auto-enabled (#756)

### Security
- `PUT /api/reports/:id` only accepts name, description, config and isTemplate for non-eval reports; other fields now return 400 (#752)
- Changing, deleting, pinning, archiving, sharing, snapshotting (public links), bulk-changing and generating insights for a report now require a coach, org admin or site admin role in the report's own organization (the creator keeps edit and delete of their own report) (#762, #763)
- `GET /api/organizations/public` returns only its display fields; it used to expose join codes and AI prompt context (#761)
- Model-written images no longer render in coaching insights (#758)
- Dependency overrides for `glob` and `minimatch`; documented audit exclusions clear the Security Audit check (#779)

### Changed
- Dependency bumps: Radix scroll-area, popover and checkbox, jspdf-autotable, simple-statistics 8, @anthropic-ai/sdk 1.8.0, @tailwindcss/vite, @testing-library/user-event (#749, #765, #767, #768, #769)
- Coach-notes migration renumbered 0181 to 0182 (#760); test-only coverage hardening (#764)

### Deployment notes
- Migrations, all idempotent and applied with `npm run db:migrate:manual`: `0181_seed_hs_football_position_tiers` (upsert seed), `0182_add_coach_notes_and_ai_style_example` (additive columns), `0183_add_ai_prompt_overrides` (column plus `audit_logs_action_valid` CHECK re-defined), `0184_add_org_ai_prompt_overrides`, `0185_add_athlete_notes` (new table), `0186_add_metric_meaning` (nullable columns). Numbers 0179 and 0180 are intentionally unused (reserved for AM-FEAT-024, #733-#735, not in this release). 0183-0185 were already applied to staging; tracking is by file name, so the re-run is a no-op.
- No new environment variables.
- Clients that PUT extra fields on a report now get 400. Athletes who are not the creator can no longer change, share or delete reports.

### Known risks
- #754 single-call AI analysis and coach-notes prompt never had its live eval (`scripts/eval-ai-insights.ts`) run against a real model; read real outputs before relying on quality (also applies to the later family-insight prompt changes #774-#778).
- CI E2E is red at baseline on every PR (#490); it is not caused by this release. The eval-report and coach-notes E2E specs were run locally.

## [0.37.1] - 2026-11-13

### Fixed
- Dashr CSV import: Flying rows with a 0 or 1 yd run-in are treated as dashes, and best attempts are grouped by numeric Final Distance (#748)

### Deployment notes
- No migrations, no API changes, no new environment variables.

## [0.37.0] - 2026-11-07

### Added
- Report templates manage page and editor. `/reports/templates` lists the organization's templates with Edit and Delete (linked from the Reports page and wizard step 1); `/reports/templates/new` and `/reports/templates/:templateId` edit name, description, metrics, benchmark sets, individual benchmarks and team and individual chart choices. Coaches, org admins and site admins only. Removed or disabled items show as "Unavailable" and are kept until the user removes them (#739)

### Changed
- The metric, benchmark and chart pickers are now shared components between the report wizard and the template editor; no wizard behavior change (#738)

### Deployment notes
- No migrations, no API changes, no new environment variables. Web only.
- Known limit: concurrent template edits are last-write-wins (PATCH has no version check).

## [0.36.0] - 2026-11-05

### Added
- Age-group hands-on-hips CMJ tiers for `JUMP_CMJ_HOH` per sex (Elite / Advanced / Good / Average for MS 11-13, HS 14-18, College 19-22, Pro 23+), from OVR Performance normative data, with two template sets, enabled for every organization. Values are provisional compiled norms. Migration `0178` (#732)

### Fixed
- Tier bar marker lands in the matched tier for single-cutoff tiers (for example HS boys 40yd, which store one `<=` cutoff per tier and no min/max). Before, the marker always sat in the best tier. New reports carry real bands for these tiers; old snapshots still place the marker by the matched tier.
- Team Benchmark Standing: the team average on single-cutoff tiers is graded by its band instead of always showing the best tier, and the athlete dots are placed by band.
- Tier bars print each tier's boundaries under the bar (for example `≤ 4.6 s`, `4.6–4.8 s`, `> 5.2 s`; a shared boundary belongs to the better tier). The PDF "Benchmark Tier Reference" table prints the same ranges in ASCII (`<=`, `-`) with the unit or m:ss; tiers with no bounds still print `-`. (#731)
- `GET /api/analytics/benchmark-tiers` picks the tier group for the athlete's sex and age instead of the lowest display order group. Behavior change for existing groups: male and unknown-sex athletes no longer get a comparison on female-only metrics (`RSI_L`, `RSI_R`, `RSI_ASYM`, `AGILITY_505_M_LSI`, `AGILITY_505_YD_LSI`), female and unknown-sex athletes lose it on `DASH_40YD`, and athletes outside a group's age bounds get none. With no birth date the age check is skipped (#732)

### Deployment notes
- Migration `0178` is new. Apply with `npm run db:migrate:manual`. It inserts 32 `cmjhoh-*` tier rows, 2 template sets and enablement rows for every organization; a `_down` script removes them.
- Known limits: reports saved before 0.36.0 keep unlabeled tiers (the marker is still correct); the trend chart `currentTierName` puts a value exactly on a cutoff in the worse tier; the benchmark-tiers route still ignores `sport`.

## [0.35.1] - 2026-11-04

### Fixed
- Tier bars on benchmark charts are readable: shared tier palette with mid-tone fills and dark text (blue, green and red were unreadable; `emerald` and `bronze` are not CSS colors). The "You" marker is bordered with a tag and pointer, labels are 12px, and hex tier colors now render instead of gray (#728)
- Report PDF tables: tier tints use the same palette (red, green, yellow and orange no longer fall back to gray); the "Benchmark Tiers" heading is no longer orphaned; the Actual column no longer wraps; open ranges use `>=`/`<=`; tier gaps always show 2 decimals (#728)
- Report glossary lists only metrics shown in the report, named from the report's metric labels; duplicate consecutive chart titles (for example "Sprint runs — Yards") print once (#728)
- Sprint runs card shows one best-fly card per run-in; before, a single RI20 card could show a slower time than RI30. The arrow hint is hidden with fewer than 2 runs (#728)
- Report dates: the client sends its time zone (validated, UTC fallback). The cover shows the event date, "Generated:" uses the caller's zone, dates use one format (`Oct 31, 2026`), and an `Event:` line appears when the report was created from an event (#728)
- Built-in unit notes read "Measured in s" (#728)
- Approach Jump explanation is sport- and unit-neutral instead of volleyball-specific. Migration `0177` (#728)

### Deployment notes
- Migration `0177` is new. Apply with `npm run db:migrate:manual`. It rewrites `what_it_measures` and `why_it_matters` for `APPROACH_JUMP` only while each still equals the 0159 seed text, so admin edits are kept; a `_down` script is included.
- Known limits: GET PDF routes still format times in UTC; `TeamReportView` still has the raw tier-colour text issue.

## [0.35.0] - 2026-11-03

### Added
- Individual reports can include a sprint runs section (summary tiles, gate and interval table, PR and "faster" markers) in the coach view, athlete view, public snapshot and PDF. New `charts.sprintRuns` option in the report wizard, default on. Report payloads carry slimmed rows only (no file names, importer ids, free-text notes or measurement ids); the PDF shows the newest 48 runs per unit (#725)
- Report wizard "Select Metrics" step groups metrics by category and sorts them naturally within each group (#724)

### Fixed
- 10/5 repeat hop metrics (`RSI_105`, `RSI_105_HEIGHT`, `RSI_105_GCT`) now apply to all sports instead of Soccer only. Migration `0176` (#722)
- Clearing the last sport or org type in the admin metric edit form now saves (#722)
- Tier marker on benchmark charts sat in the worse tier when a value fell on a shared tier boundary; it now matches the tier label (#723)

### Maintenance
- Dependency bumps: `dexie` 4.4.7, `@radix-ui/react-accordion` 1.3.1, `react-context-menu` 2.4.1, `react-navigation-menu` 1.4.1, `react-toggle` 1.2.1 (#717-#721)

### Deployment notes
- Migration `0176` is new. Apply with `npm run db:migrate:manual`. It sets `sport_associations = NULL` on `RSI_105`, `RSI_105_HEIGHT` and `RSI_105_GCT` (this also clears any tag an admin set on `RSI_105`); prior values are backed up in `site_metrics_sport_backup_0176` and a `_down` script is included.

## [0.34.0] - 2026-11-01

### Added
- 10/5 repeat hop: average jump height (`RSI_105_HEIGHT`, inches) and average ground contact time (`RSI_105_GCT`, seconds) as entered metrics, enabled automatically for every organization that has `RSI_105`. `RSI_105` itself is still entered, not computed from them. Migration `0175` (#714)

### Changed
- The general `/api` rate limit is now 600 requests per 15 minutes per signed-in user (was 100), configurable with the `API_RATE_LIMIT` env var; invalid values fall back to 600 (#712)

### Fixed
- DashR CSV import rejected Pro Agility and 5-10-5 rows with a blank Final Distance as "Invalid or missing final distance". Final Distance is no longer required for those drills or used to tell their attempts apart (#713)

### Deployment notes
- Migration `0175` is new. Apply with `npm run db:migrate:manual`. It is additive only (new `site_metrics` rows plus org enablement); a `_down` script is included.
- Optional: set `API_RATE_LIMIT` on Railway to override the 600 default.

## [0.33.0] - 2026-11-01

### Added
- Single-leg triple hop with a bilateral landing as its own per-leg metrics (`HOP_SL_TRIPLE_BL_L`, `_R`, derived `HOP_SL_TRIPLE_BL_LSI`), enabled for every organization that has the stick-landing triple hop, plus a Bilateral Landing Asymmetry Screening set. Migration `0174` (#707)
- Join-code sign-ups to an Auto-Approve organization are added automatically once the email is verified, instead of instantly before verification (#705)
- Membership-request approvals now live on the User Management page: site admins see every organization, org admins their own (#708)
- Org admins get a User Management link and page access (#704)
- Read-only metric details dialog for coaches and org admins, and a read-only Metrics nav item for coaches (#701)
- Metric and benchmark lists are grouped under collapsible category headers (#702)

### Changed
- Generic age-group 5-10-5 benchmarks per sex replace the sport-specific ones. The old rows and sets are deactivated, not deleted, so saved reports still resolve. Migration `0172` (#699)
- API: `GET /api/organizations-with-users` now returns only organizations the caller administers and 403 otherwise; `POST /api/invitations` rejects `role: "site_admin"` from non-site-admins (#704)
- API: user, invitation and membership-request responses use allowlists. Credential, MFA, lock, OAuth and consent fields and invitation links are no longer returned to org members; member views of the roster drop `birthYear` (#706)

### Fixed
- Enabling a seeded site benchmark (text slug id) for an organization returned 400 "Invalid benchmark ID format" (#700)
- Assigning a user with no organization as site admin failed with 500 because `audit_logs_action_valid` rejected the audit action. Migration `0173` adds the missing actions (#703)
- Auto-join from a join code now applies the login gate's COPPA rules on every path; only `not_applicable` and `consented` users can be admitted (#709)

### Security
- Response-boundary allowlists for user, invitation and membership-request data (#706) and tightened roster and invitation authorization (#704); COPPA allowlist for join-code admission (#709)

### Deployment notes
- Migrations `0172`-`0174` are new. Apply with `npm run db:migrate:manual`. All three are additive or deactivate-only (no destructive up-migrations).
- Staging deploys for #708 and #709 were still running when this release was prepared. Confirm `0172`-`0174` appear in `manual_migrations` on staging before merging.

## [0.32.0] - 2026-10-30

### Added
- Single-leg triple hop Limb Symmetry Index (`HOP_SL_TRIPLE_LSI`, shorter leg over longer leg x 100), a Triple Hop Asymmetry Screening benchmark set and soccer distance tiers per leg for male and female athletes. Migration `0169` (#691)
- 5-10-5 agility tier benchmarks (Elite / Competitive / Average / Developing) per sex, sport and level, with template sets. Provisional norms; eval reports keep comparing to the single age-group Average. Migration `0170` (#693)
- High school boys 40-yard dash tiers (Elite <=4.60 s through Below Average <=5.50 s) and a matching site benchmark set, from OVR Performance laser-timed, rolling-start data. Migration `0171` (#692)
- Every athlete must have a birthdate and a real email: athletes missing either (OAuth sign-ups, legacy and CSV-imported athletes with placeholder emails) are sent to a post-login "Complete your profile" page. Under-13 athletes go to `pending_consent` and need a parent email (#695)

### Changed
- Single-leg triple hop is now measured in feet instead of meters: site metric unit and range, measurements, benchmarks, report benchmarks and goals are converted. Migration `0168` (#691). It also accepts units already spelled Feet/ft and normalizes them to `ft` (#696)
- API: incomplete athletes get `403 profile_incomplete`; consent-blocked users get `403 coppa_*`; revoking consent deletes the athlete's sessions (#695)
- Dependency bumps: @radix-ui/react-menubar, react-collapsible, react-separator, @testing-library/user-event (#686, #687, #688, #690)

### Deployment notes
- Migrations `0168`-`0171` are new. Back up first: `0168` rewrites stored measurement values. After `npm run db:migrate:manual`, run `POST /api/admin/recalculate-derived-metrics` to backfill the LSI.
- Coaches should be told that CSV-imported athletes will be asked to complete their profile at first login.

## [0.31.0] - 2026-10-25

### Added
- Dashr import derives a fly 10 from every pair of dash gates 10 yd apart. A 40yd dash with 10/20/30 gates now yields RI10, FLY10_TIME and RI30. The fastest in-range candidate wins, and a direct Flying measurement suppresses the derived one. Meters are unchanged (#676)
- Sprint runs history card on the athlete dashboard and profile, with personal-best and faster-than-previous markers (#677)
- Report pages: "Copy for LLM" exports only what the report shows (selected metrics, best values, benchmarks, optional trends and F-V, insights, glossary) (#680)
- Coaching Insights can be written or edited by hand without generating first, including in organizations with AI off. Editing requires coach, org admin or site admin in the report's own organization (#680)
- Individual-report AI insights now also see the dated history, peer distribution, teams, composite index and Force-Velocity profile when the report shows them (#681)

### Fixed
- Time inputs have full keyboard support, so the m:ss colon is typeable (#672)
- Benchmark achievement summary counts each athlete once per benchmark (#674)
- Team report AI insights no longer blocked by minors elsewhere in the organization: the parental-consent gate checks only the athletes the report covers (#679)
- Larger app icon in browser tabs and on phones; separate maskable and apple-touch icons (#682)

### Changed
- AI insights prompt is de-identified: no athlete, organization, report, team, event or cohort names and no exact age (age band instead). The first name is filled in locally after the response. The insights footer reads "Evaluation Written:" instead of "Generated on:" (#680)
- Patched npm audit advisories (body-parser, dompurify, multer, undici, ip-address); happy-dom bumped to ^21.0.4. The zod advisory GHSA-mrhx-c7xc-m3w5 is excluded in `scripts/security-audit.sh` until the zod 4 migration (#683)
- CI: failing E2E specs are quarantined (`tests/e2e/quarantine.json`) so the E2E suite can gate (#673)
- CI: the full Playwright suite no longer runs against deployed staging (#675)

## [0.30.1] - 2026-10-19

### Fixed
- Athletes opening a shared individual or team report from My Reports got a blank screen; the report views called a hook after their loading early return (#669)
- A render error on any page now shows a fallback with a Reload button instead of blanking the whole app (#669)
- Hooks called after an early return in the athletes, metrics management, sidebar, coaching insights and box plot components (#669)

### Added
- `npm run lint:hooks` (ESLint, `react-hooks/rules-of-hooks` only), run in CI in the type check job (#669)

### Changed
- Dev dependencies: eslint 10, eslint-plugin-react-hooks 7, typescript-eslint 8 (#669)

## [0.30.0] - 2026-10-19

### Added
- AI insights: shared system prompt, grounded recommendations, trend improvements and event context in the prompt, plus an offline eval harness (`scripts/eval-ai-insights.ts`) (#659, #660)

### Fixed
- AI insights prompt now grounded in real stats, benchmark facts and data limits (#658)
- EUR / RSI tier benchmarks renamed so the athlete profile shows the right group label (EUR, RSI Left, RSI Right, RSI Asymmetry). Migration `0167` (#657)

### Changed
- Dependencies: @radix-ui/react-slider 1.6.1, @radix-ui/react-radio-group 1.5.1, @tanstack/react-query 5.104.3 (#662, #663, #664)

## [0.29.0] - 2026-10-18

### Added
- Report templates: save a report's configuration as a template and reuse it; reports can now use multiple benchmark sets. Migration `0166` (#654)

### Fixed
- Seeded squat jump benchmarks removed. Migration `0165` (#653)

## [0.28.0] - 2026-10-17

### Added
- Team reports match individual reports: metric labels instead of raw codes and metric-group headings in the PDF and web view, plus an empty state when no athlete has measurements (#649)
- Benchmark and benchmark-set pickers are searchable and filterable, with group headings, filter chips and smart default filters (#650)

### Fixed
- Women's soccer 20/30/40 yd benchmarks are corrected to the Vescovi 2011 electronic-timing data; rows without a source are switched off (`is_active=false`). Manual migration `0164` (#648)

## [0.26.0] - 2026-10-16

### Added
- **Duration (mm:ss) metrics** - metrics can use a `duration` display format, set by an admin toggle (new `display_format` column on `site_metrics` and `custom_org_metrics`). Coaches enter `6:42.5`; values show as mm:ss in grids, charts, leaderboards, reports and the eval report. Storage and analysis stay in seconds. CSV export gains a last `display_value` column (#625, #629, #630)
- `AGILITY_COD_DEFICIT_M_INTERP` derived metric: change-of-direction deficit for evals that run the 5-0-5 in meters and the sprint in yards (#624)

### Changed
- Eval report uses the meter 5-0-5 and the interpolated COD deficit for every organization; yard 5-0-5 rows are no longer offered (#628)
- Metric units now show on dashboards, with uniform spacing (`1.10 s`) (#631)
- Lower-is-better is resolved from the metric's own type, with one shared resolver on server and web; empty `METRIC_CONFIG` removed (#632, #633, #637)
- Org metric toggles are staged and saved in one request (#626)

### Fixed
- Calendar dates show on the correct day west of UTC (#636)
- Reports show selected site benchmarks when the organization has no enablement row (#635)
- Achievement history is scoped to the measurement's organization; report metric info is org-aware; goal update checks direction (#634)
- Athlete selector ranks time metrics fastest first (#638)
- CSV/OCR import of mm:ss times (#625)

### Security
- Org metric write routes are restricted to org admins (#627)

### Deploy notes
- New migrations 0161 and 0162; run `npm run db:migrate:all`

## [0.15.1] - 2026-01-23

### Security
- Resolve critical security and data integrity issues from v0.15.0 release

### Fixed
- Remove leftover merge conflict markers and duplicate declarations

### Tests
- Update OAuth tests for multi-user security blocking behavior

## [0.15.0] - 2026-01-21

### Added
- **Benchmark Sets** - Group benchmarks into sets for easier management (#297)
- **Profile Merge** - Org admins can merge duplicate athlete profiles (#299)
- **Report Multi-Share** - Share reports with multiple athletes simultaneously (#298)

### Fixed
- OAuth duplicate user prevention and multi-account linking (#300)
- Critical security and data integrity issues in release process

## [0.2.0] - 2024-12

### Added
- **Events Feature** - Complete event management system (#287)
- **Athlete Org Switcher** - Athletes can switch between organizations
- **Derived Metrics** - Automatic calculation of derived performance metrics
- **Push Notifications** - Real-time notification system
- **Import Wizard** - Improved CSV import experience with validation preview
- **Benchmark Overlay** - Visual comparison against benchmark standards
- **Benchmark Standards** - Added benchmarks for soccer and volleyball athletes

### Changed
- Major security enhancements throughout the application
- Improved audit logging with better type safety
- Migration system improvements for idempotency and safety

### Fixed
- E2E authentication and session handling in CI
- OAuth skip conditions for E2E tests
- Various migration and deployment fixes

## [0.1.0] - 2024-11

### Added
- Initial release of AthleteMetrics
- Multi-tenant organization support
- Team and athlete management
- Performance measurement tracking
- Analytics dashboard with charts
- CSV import/export functionality
- Role-based access control (Site Admin, Org Admin, Coach, Athlete)
- Wellness module with customizable templates
- OCR support for measurement photo uploads

[Unreleased]: https://github.com/johnahull/AthleteMetrics/compare/v0.15.1...HEAD
[0.15.1]: https://github.com/johnahull/AthleteMetrics/compare/v0.15.0...v0.15.1
[0.15.0]: https://github.com/johnahull/AthleteMetrics/compare/v0.2.0...v0.15.0
[0.2.0]: https://github.com/johnahull/AthleteMetrics/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/johnahull/AthleteMetrics/releases/tag/v0.1.0
