-- Down Migration 0195: TOP_SPEED_MPH back to FLY10_TIME only
--
-- Restores dependent_metrics to {fly10_time}, drops alternativeSources, and puts the 0192 description back when it is
-- still the one 0195 set. Only the row still carrying the production formula is touched. Calculated TOP_SPEED_MPH rows
-- that came from a FLY10_TIME_RI30 leg are not removed; recalculate to refresh them.
-- Also forgets the manual_migrations row so db:migrate:manual re-applies 0195.

-- Lowercase on purpose: that is the pre-0195 production value (the up migration writes the uppercase codes; the calculator
-- matches case-insensitively).
UPDATE site_metrics
   SET dependent_metrics = ARRAY['fly10_time'],
       calculation_config = calculation_config - 'alternativeSources',
       updated_at = NOW()
 WHERE code = 'TOP_SPEED_MPH'
   AND is_derived = true
   AND formula = '10/fly10_time*2.045';

UPDATE site_metrics
   SET description = 'Top running speed reached during a sprint, in miles per hour. From timing gates it is worked out from the fastest 10 yards of a dash and reads about 1-3% below a GPS or radar peak.',
       updated_at = NOW()
 WHERE code = 'TOP_SPEED_MPH'
   AND description = 'Top running speed in miles per hour: the average speed over the fastest 10-yard fly with a 20 or 30 yard run-in. Being an average over 10 yards, it reads about 1-3% below a GPS or radar peak.';

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0195_top_speed_20_30_run_in';
  END IF;
END $$;
