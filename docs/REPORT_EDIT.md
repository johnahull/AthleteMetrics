# Editing a saved report

Open a team or individual report and press **Edit report** (`/reports/:id/edit`). Coach, org admin and site admin of the report's organization only. Eval reports are frozen.

Editable: name, description, timeframe, metrics, benchmarks, charts. Not editable: athlete, report type, filters, group comparison, audience, composite weights. Weights of removed metrics are dropped; added metrics have none. Event reports keep their stored timeframe.

To remove benchmarks, press **Selected only** and uncheck them. A tier group is removed as a whole. Adding a benchmark set copies its current benchmarks into the report.

- Report data is computed on each view, so people the report was sent to see the change.
- Public links keep the old results, metrics and benchmarks, but read name, description, coaching insights and result notes live (name and description in the link's PDF).
- Concurrent edits are last-write-wins.

`PUT /api/reports/:id` refuses (400) to change an individual report's athlete or to save a custom timeframe without a valid start and end.
