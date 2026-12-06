-- Down Migration 0192: Remove DASH_50YD and DASH_60YD
--
-- Refuses to run if any measurement, goal, report benchmark, event metric,
-- custom benchmark or site benchmark references either code, so no data is
-- orphaned or cascade-deleted. peer_percentile_cache rows are not checked: it is
-- a recomputable cache that cascade-deletes with the site_metrics row.
-- TOP_SPEED_MPH is kept (it predates 0192 in prod and holds benchmarks); only its
-- description goes back to the 0160 text when it is still the one 0192 set, and the
-- org rows 0192 added stay (enabling it is harmless).
-- Also forgets the manual_migrations row so db:migrate:manual re-applies 0192.

DO $$
DECLARE
  v_measurements INTEGER;
  v_goals INTEGER;
  v_report_benchmarks INTEGER;
  v_event_metrics INTEGER;
  v_custom_benchmarks INTEGER;
  v_site_benchmarks INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_measurements FROM measurements WHERE metric IN ('DASH_50YD', 'DASH_60YD');
  SELECT COUNT(*) INTO v_goals FROM goals WHERE metric IN ('DASH_50YD', 'DASH_60YD');
  SELECT COUNT(*) INTO v_report_benchmarks FROM report_benchmarks WHERE metric_code IN ('DASH_50YD', 'DASH_60YD');
  SELECT COUNT(*) INTO v_event_metrics FROM event_metrics WHERE metric_code IN ('DASH_50YD', 'DASH_60YD');
  SELECT COUNT(*) INTO v_custom_benchmarks FROM custom_benchmarks WHERE metric_code IN ('DASH_50YD', 'DASH_60YD');
  SELECT COUNT(*) INTO v_site_benchmarks FROM site_benchmarks WHERE metric_code IN ('DASH_50YD', 'DASH_60YD');

  IF v_measurements + v_goals + v_report_benchmarks + v_event_metrics + v_custom_benchmarks + v_site_benchmarks > 0 THEN
    RAISE EXCEPTION 'Migration 0192 (down) refused: DASH_50YD / DASH_60YD are still referenced (% measurements, % goals, % report_benchmarks, % event_metrics, % custom_benchmarks, % site_benchmarks). Delete them first if removal is intended.',
      v_measurements, v_goals, v_report_benchmarks, v_event_metrics, v_custom_benchmarks, v_site_benchmarks;
  END IF;
END $$;

-- organization_metrics rows cascade-delete with the site_metrics rows.
DELETE FROM site_metrics WHERE code IN ('DASH_50YD', 'DASH_60YD');

UPDATE site_metrics
   SET description = 'Top running speed reached during a sprint, in miles per hour.', updated_at = NOW()
 WHERE code = 'TOP_SPEED_MPH'
   AND description = 'Top running speed reached during a sprint, in miles per hour. From timing gates it is worked out from the fastest 10 yards of a dash and reads about 1-3% below a GPS or radar peak.';

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0192_add_dash_50_60yd';
  END IF;
  RAISE NOTICE 'Migration 0192 (down): Removed DASH_50YD and DASH_60YD.';
END $$;
