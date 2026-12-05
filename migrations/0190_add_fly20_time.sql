-- Migration 0190: FLY20_TIME (number provisional; renumber at merge)
--
-- A DashR "Flying 20" row (Start Distance 20, gate at 10, Final Distance 20) is one run: 20 yards timed after a
-- 20-yard run-in. It is stored as FLY20_TIME with its two 10 yd legs as splits (FLY10_TIME and FLY10_TIME_RI30).
-- No benchmark rows are seeded (no research basis yet), so it shows a time but no tier.
--
-- Block layout:
--   A - the metric, copying FLY10_TIME's shared fields (validation range and explanation text are its own)
--   B - enable it for every org that has FLY10_TIME enabled
--   C - RAISE NOTICE summary

-- ============================================================================
-- Block A - FLY20_TIME
-- ============================================================================
INSERT INTO site_metrics (
  code, label, category, unit, metric_type, is_system_default, is_active,
  display_order, description, short_description, what_it_measures, why_it_matters,
  validation_min, validation_max, decimal_precision, color, icon
)
SELECT 'FLY20_TIME', '20-Yard Fly, 20 yd run-in', base.category, base.unit, base.metric_type, true, true,
       base.display_order,
       'Time to cover 20 yards after a 20-yard run-in. Not comparable to 10-yard fly times or to fly times from other run-in distances.',
       'How fast you cover 20 yards after a 20-yard run-in.',
       'Time to run 20 yards after a 20-yard run-in. The athlete reaches the timed zone near full speed and has to hold it for 20 yards, so it shows top speed and how well it is kept.',
       'Fly times are only comparable within one distance and one run-in. Repeating the same protocol shows real change in speed over time; the two 10-yard splits show where in the 20 yards time is lost.',
       1.6, 6.0, base.decimal_precision, base.color, base.icon
  FROM site_metrics base
 WHERE base.code = 'FLY10_TIME'
-- color and icon are deliberately not updated, so admin customisations survive a re-run. is_active and
-- is_system_default are left out too: an admin may have deactivated the metric, and a re-run must not undo that.
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  category = EXCLUDED.category,
  unit = EXCLUDED.unit,
  metric_type = EXCLUDED.metric_type,
  description = EXCLUDED.description,
  short_description = EXCLUDED.short_description,
  what_it_measures = EXCLUDED.what_it_measures,
  why_it_matters = EXCLUDED.why_it_matters,
  validation_min = EXCLUDED.validation_min,
  validation_max = EXCLUDED.validation_max,
  decimal_precision = EXCLUDED.decimal_precision,
  updated_at = NOW();

-- ============================================================================
-- Block B - Enable for orgs that already have FLY10_TIME enabled
-- ============================================================================
INSERT INTO organization_metrics (organization_id, metric_code, is_enabled, display_order)
SELECT om.organization_id, 'FLY20_TIME', true, om.display_order
  FROM organization_metrics om
 WHERE om.metric_code = 'FLY10_TIME' AND om.is_enabled = true
ON CONFLICT (organization_id, metric_code) DO NOTHING;

DO $$
BEGIN
  RAISE NOTICE 'Migration 0190: FLY20_TIME seeded.';
END $$;
