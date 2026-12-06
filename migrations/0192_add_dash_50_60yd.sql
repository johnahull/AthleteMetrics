-- Migration 0192: DASH_50YD, DASH_60YD and TOP_SPEED_MPH for dash imports (number provisional; renumber at merge)
--
-- A DashR 60 yd dash is stored as DASH_60YD with its gates (10-50 yd) as splits; the 50 yd gate is DASH_50YD.
-- Device imports now also derive TOP_SPEED_MPH from the fastest 10 yards of a yard dash, so the metric must exist
-- (higher is better) wherever dashes are imported. No benchmark rows are seeded for the new dashes.
--
-- Block layout:
--   A - DASH_50YD and DASH_60YD, copying DASH_40YD's shared fields (label, range and text are their own)
--   B - TOP_SPEED_MPH: inserted when missing; the description (gate method) replaces only a stock description
--   C - enable all three for every org that has DASH_40YD enabled
--   D - RAISE NOTICE summary

-- ============================================================================
-- Block A - DASH_50YD, DASH_60YD
-- ============================================================================
INSERT INTO site_metrics (
  code, label, category, unit, metric_type, is_system_default, is_active,
  display_order, description, short_description, what_it_measures, why_it_matters,
  validation_min, validation_max, decimal_precision, color, icon
)
SELECT v.code, v.label, base.category, base.unit, base.metric_type, true, true,
       base.display_order, v.description, v.short_description, v.what_it_measures, v.why_it_matters,
       v.validation_min, v.validation_max, base.decimal_precision, base.color, base.icon
  FROM site_metrics base
 CROSS JOIN (VALUES
   ('DASH_50YD', '50-Yard Dash',
    'Time to sprint 50 yards from a stationary start. Usually the 50-yard gate of a 60-yard dash.',
    'How fast you cover 50 yards from a standstill.',
    'Time to run 50 yards from a standing start. It covers the start, the build to top speed and some yards at top speed.',
    'Compare it only with other 50-yard times. Within a 60-yard dash, the gaps between gates show where speed is gained or lost.',
    5.0, 12.5),
   ('DASH_60YD', '60-Yard Dash',
    'Time to sprint 60 yards from a stationary start: acceleration, top speed and how well it is held.',
    'How fast you cover 60 yards from a standstill.',
    'Time to run 60 yards from a standing start. Past 40 yards most athletes are at top speed, so it also shows how well that speed is held.',
    'A common baseball and softball sprint. The 10-yard gaps of the run show the fastest 10 yards, which gives top speed.',
    6.0, 15.0)
 ) AS v(code, label, description, short_description, what_it_measures, why_it_matters, validation_min, validation_max)
 WHERE base.code = 'DASH_40YD'
-- color and icon are deliberately not updated, so admin customisations survive a re-run.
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
-- Block B - TOP_SPEED_MPH (exists in prod since 0129; missing on a db:push database)
-- ============================================================================
INSERT INTO site_metrics (
  code, label, category, unit, metric_type, is_system_default, is_active, display_order, description, decimal_precision
)
VALUES (
  'TOP_SPEED_MPH', 'Top Speed (MPH)', 'speed', 'mph', 'higher_is_better', true, true, 0,
  'Top running speed reached during a sprint, in miles per hour. From timing gates it is worked out from the fastest 10 yards of a dash and reads about 1-3% below a GPS or radar peak.',
  2
)
-- Only the stock descriptions of 0129 / 0160 are replaced: an admin's own text and every other field stay
ON CONFLICT (code) DO UPDATE SET
  description = EXCLUDED.description,
  updated_at = NOW()
WHERE site_metrics.description IS NULL
   OR site_metrics.description IN (
     'Top running speed reached during a sprint, in miles per hour.',
     'Maximum sprint speed in miles per hour, derived from gate splits.'
   );

-- ============================================================================
-- Block C - Enable for orgs that already have DASH_40YD enabled
-- ============================================================================
INSERT INTO organization_metrics (organization_id, metric_code, is_enabled, display_order)
SELECT om.organization_id, v.code, true, om.display_order
  FROM organization_metrics om
 CROSS JOIN (VALUES ('DASH_50YD'), ('DASH_60YD'), ('TOP_SPEED_MPH')) AS v(code)
 WHERE om.metric_code = 'DASH_40YD' AND om.is_enabled = true
   AND EXISTS (SELECT 1 FROM site_metrics sm WHERE sm.code = v.code)
ON CONFLICT (organization_id, metric_code) DO NOTHING;

DO $$
BEGIN
  RAISE NOTICE 'Migration 0192: DASH_50YD, DASH_60YD seeded; TOP_SPEED_MPH ensured.';
END $$;
