# Report templates

A report template saves the metrics, benchmark sets, individual benchmark picks and chart choices from the report wizard, so a coach picks it in step 1 ("Start from template") instead of re-choosing them for every team or individual report.

## What a template stores

- `metrics`: metric codes (at least one).
- `benchmarkSetIds`: sets are stored by id, so a new report uses each set's current contents. Saved reports stay frozen: the wizard expands the sets into `config.benchmarks.site/custom` and records `setIds` / `setNames`.
- `siteBenchmarkIds`, `customBenchmarkIds`: individual picks.
- `charts`: `{ team?, individual? }`. One template fits both report types; the wizard applies the entry for the current type and saving merges the current type over the other one.

Not stored: timeframe, filters, audience, athletes, composite weights.

In the wizard the report gets the deduped union of every chosen set's items and the individual picks.

## Managing templates

Reports page, **Manage templates** (also linked from wizard step 1): `/reports/templates` lists the organization's templates with Edit and Delete; `/reports/templates/new` and `/reports/templates/:templateId` edit name, description, metrics, benchmark sets, individual benchmarks and the team and individual chart choices. Pages: `packages/web/src/pages/report-templates.tsx`, `report-template-edit.tsx`; the pickers are shared with the wizard (`components/reports/template-fields/`).

- Access: coach, org admin, site admin of the organization (`canManageEvent`, org-scoped), otherwise redirected. The API already 404s everyone else.
- Organization: the chosen one, else the member's first (`use-template-organization.ts`).
- **Unavailable items stay.** Metrics, benchmarks and sets that were removed or switched off since the template was saved show as "Unavailable" and are saved unchanged until the user removes them. The wizard still drops them when applying a template. If a metric, benchmark or set list fails to load (or a set fails with anything but 404), Save is disabled.
- Charts: a chart type (team / individual) the user never touches is saved exactly as stored; touching one writes that type's full set of keys (`setTemplateCharts`).
- No GET-by-id route: the editor finds the template in the cached list.
- Concurrent edits are last-write-wins (PATCH has no version check): saving in the editor can overwrite a change made in the wizard meanwhile.

## API

| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/organizations/:orgId/report-templates` | list |
| POST | `/api/organizations/:orgId/report-templates` | 201; 409 on duplicate name |
| PATCH | `/api/report-templates/:id` | 409 on duplicate name; `description: null` clears it |
| DELETE | `/api/report-templates/:id` | 204 |

Schemas: `packages/shared/report-template-schemas.ts`. Table: `reportTemplates` (migration `0166_add_report_templates.sql`, number provisional). Web hooks: `packages/web/src/lib/report-templates-api.ts`.

## Authorization

Templates are shared org-wide. Coach, org admin and site admin of the template's own organization can read and write (`isMeasurementWriterRole(getOrgRole(user, orgId))`). Everyone else, including athletes and non-members, gets 404.

## Stale ids

When a template is applied, ids that no longer exist are dropped (not routed through `splitBenchmarkSelection`, which keeps stale ids) and counted in one "N items no longer available" note:

- metrics must be in the org's enabled metrics;
- individual picks must be in the org's enabled benchmarks;
- set ids must be in the org's visible set list, and the set detail must not return 404 (a 404 later in step 6 is dropped and counted too).

The template select is disabled until the metric, benchmark and set lists have loaded, so a slow list is never reported as "gone". Other set load errors keep Create blocked and offer Retry.

## Tier-group warning

Overlapping sets can bring more than one tier group for a single metric. The tier-distribution chart handles that, but the team table badge and the PDF label use only the first tier group. Step 6 shows a warning when the chosen benchmarks span more than one tier group for any metric.

## Run section levels (Sprint runs, Flying runs)

Individual reports and templates pick a level for the two run sections: Off / Summary / Every run (Flying runs: Off / Summary until its run list ships in a later PR).

- Config: the booleans `charts.sprintRuns` / `charts.flyRuns` stay the on/off switch. The optional keys `charts.sprintRunsDetail` / `charts.flyRunsDetail` (`'summary' | 'full'`) say how much a section that is on shows. Off writes `false` and drops the level key. Team reports never carry these keys.
- Resolution (`resolveRunDetail` / `runLevel` in `packages/shared/report-charts.ts`): boolean off = off (a stale level is ignored); on with a level = that level; on without a level = the legacy view, sprint `full` (today's run table) and fly `summary` (today's tiles). Reports with no `charts` object keep both off. A stored flying `full` is accepted and shows as Summary in the builder.
- Old reports, public-link snapshots and templates saved without a level keep today's view. New reports and new templates start Sprint runs at Summary; Flying runs stays off and turns on at Summary.
- Every run warns in the builder that public links to the report show every run.
- Rollback: a server without these keys rejects them in templates with 400 (the template chart schema is strict) and strips them on report create / update, so a report saved there silently returns to the legacy level.

## Limits

Name 1 to 200 characters and unique per organization; description up to 2000; at most 200 ids per list.
