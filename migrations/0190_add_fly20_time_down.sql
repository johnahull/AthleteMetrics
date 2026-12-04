-- Down Migration 0190: Remove FLY20_TIME
--
-- Refuses to run if any measurement, goal, report benchmark, event metric,
-- custom benchmark or site benchmark references FLY20_TIME, so no data is
-- orphaned or cascade-deleted. peer_percentile_cache rows are not checked: it is
-- a recomputable cache that cascade-deletes with the site_metrics row.
-- Also forgets the manual_migrations row so db:migrate:manual re-applies 0190.

DO $$
DECLARE
  v_measurements INTEGER;
  v_goals INTEGER;
  v_report_benchmarks INTEGER;
  v_event_metrics INTEGER;
  v_custom_benchmarks INTEGER;
  v_site_benchmarks INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_measurements FROM measurements WHERE metric = 'FLY20_TIME';
  SELECT COUNT(*) INTO v_goals FROM goals WHERE metric = 'FLY20_TIME';
  SELECT COUNT(*) INTO v_report_benchmarks FROM report_benchmarks WHERE metric_code = 'FLY20_TIME';
  SELECT COUNT(*) INTO v_event_metrics FROM event_metrics WHERE metric_code = 'FLY20_TIME';
  SELECT COUNT(*) INTO v_custom_benchmarks FROM custom_benchmarks WHERE metric_code = 'FLY20_TIME';
  SELECT COUNT(*) INTO v_site_benchmarks FROM site_benchmarks WHERE metric_code = 'FLY20_TIME';

  IF v_measurements + v_goals + v_report_benchmarks + v_event_metrics + v_custom_benchmarks + v_site_benchmarks > 0 THEN
    RAISE EXCEPTION 'Migration 0190 (down) refused: FLY20_TIME is still referenced (% measurements, % goals, % report_benchmarks, % event_metrics, % custom_benchmarks, % site_benchmarks). Delete them first if removal is intended.',
      v_measurements, v_goals, v_report_benchmarks, v_event_metrics, v_custom_benchmarks, v_site_benchmarks;
  END IF;
END $$;

-- organization_metrics rows cascade-delete with the site_metrics row.
DELETE FROM site_metrics WHERE code = 'FLY20_TIME';

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0190_add_fly20_time';
  END IF;
  RAISE NOTICE 'Migration 0190 (down): Removed FLY20_TIME.';
END $$;
